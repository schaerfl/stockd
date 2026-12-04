pipeline {
    // Ephemeral Kubernetes agent with a Docker-in-Docker sidecar. The daemon
    // is only reachable inside the pod (shared network namespace), so plain
    // TCP without TLS is acceptable. `default` is the cluster's base agent
    // template; the build runs on an amd64 node and cross-builds arm64.
    agent {
        kubernetes {
            inheritFrom 'default'
            defaultContainer 'jnlp'
            yaml '''
apiVersion: v1
kind: Pod
spec:
  nodeSelector:
    kubernetes.io/arch: amd64
  containers:
    - name: build
      image: docker:28-cli
      command: ["cat"]
      tty: true
      securityContext:
        runAsUser: 0
      env:
        - name: DOCKER_HOST
          value: tcp://localhost:2375
        - name: DOCKER_CONFIG
          value: /home/jenkins/agent/.docker
        - name: BUILDX_CONFIG
          value: /home/jenkins/agent/.buildx
      resources:
        requests:
          cpu: 500m
          memory: 1Gi
        limits:
          cpu: "3"
          memory: 6Gi
    - name: dind
      image: docker:28-dind
      # dockerd directly: the entrypoint script would enable TLS on 2376.
      command: ["dockerd"]
      args: ["--host=tcp://0.0.0.0:2375"]
      securityContext:
        privileged: true
      resources:
        requests:
          cpu: 500m
          memory: 1Gi
        limits:
          cpu: "4"
          memory: 8Gi
      volumeMounts:
        - name: docker-graph
          mountPath: /var/lib/docker
  volumes:
    - name: docker-graph
      emptyDir: {}
'''
        }
    }

    parameters {
        string(name: 'IMAGE_TAG', defaultValue: '', description: 'Empty: tag v<version> from package.json, or v<version>-N if that version is already published. Set only to force a tag. :latest is always published too.')
        string(name: 'TARGET_PLATFORM', defaultValue: 'linux/arm64,linux/amd64', description: 'Platforms to build for (arm64 is cross-built under qemu).')
    }

    environment {
        IMAGE_NAME = "schaerfl/stockd"
        TARGET_PLATFORM = "${params.TARGET_PLATFORM}"
        FORCED_IMAGE_TAG = "${params.IMAGE_TAG}"
        // IMAGE_TAG and DOCKER_IMAGE are set by the 'Resolve Image Tag' stage.
    }

    stages {
        stage('Checkout') {
            steps {
                script {
                    deleteDir()

                    checkout([
                        $class: 'GitSCM',
                        branches: [[name: '*/main']],
                        doGenerateSubmoduleConfigurations: false,
                        extensions: [[$class: 'CleanBeforeCheckout']],
                        userRemoteConfigs: [[
                            url: 'git@github.com:schaerfl/stockd.git',
                            credentialsId: 'jenkins-github-ssh'
                        ]]
                    ])

                    env.GIT_COMMIT_SHORT = sh(
                        script: 'git rev-parse --short HEAD',
                        returnStdout: true
                    ).trim()
                    env.GIT_COMMIT_FULL = sh(
                        script: 'git rev-parse HEAD',
                        returnStdout: true
                    ).trim()
                    env.GIT_COMMIT_MSG = sh(
                        script: 'git log -1 --pretty=%B',
                        returnStdout: true
                    ).trim()

                    echo "Checked out commit: ${env.GIT_COMMIT_SHORT}"
                    echo "Commit message: ${env.GIT_COMMIT_MSG}"
                }
            }
        }

        stage('Validate Project Structure') {
            steps {
                script {
                    if (!fileExists('Dockerfile')) {
                        error "Dockerfile not found in repository root!"
                    }

                    if (!fileExists('package.json')) {
                        error "package.json not found — not a valid Stockd project!"
                    }

                    if (!fileExists('backend/go.mod')) {
                        error "Go module backend/go.mod not found!"
                    }

                    if (!fileExists('backend/cmd/stockd/main.go')) {
                        error "Backend entry point backend/cmd/stockd/main.go not found!"
                    }

                    if (!fileExists('src/frontend/index.html')) {
                        error "Frontend entry point src/frontend/index.html not found!"
                    }

                    if (!fileExists('vite.config.ts')) {
                        error "Vite config not found — frontend cannot be built!"
                    }

                    echo "Project structure validated successfully"
                    echo "Building image:  ghcr.io/${IMAGE_NAME} for ${params.TARGET_PLATFORM}"
                }
            }
        }

        stage('Prepare Builder') {
            steps {
                container('build') {
                    sh '''
                        set -eu

                        # Wait for the dind daemon.
                        for _ in $(seq 1 60); do
                            docker info >/dev/null 2>&1 && break
                            sleep 2
                        done
                        docker info >/dev/null

                        # qemu handlers for the arm64 build steps.
                        docker run --privileged --rm tonistiigi/binfmt --install arm64

                        # Multi-platform builds need the docker-container driver.
                        docker buildx inspect stockd >/dev/null 2>&1 \
                            || docker buildx create --name stockd --driver docker-container
                        docker buildx use stockd
                        docker buildx inspect --bootstrap
                    '''
                }
            }
        }

        stage('Authenticate to ghcr.io') {
            steps {
                container('build') {
                    withCredentials([string(credentialsId: 'github-token', variable: 'GHCR_TOKEN')]) {
                        sh 'echo "$GHCR_TOKEN" | docker login ghcr.io --username schaerfl --password-stdin'
                    }
                    echo "Authenticated to ghcr.io as schaerfl"
                }
            }
        }

        // Tag = `v` + package.json version (kept equal to the newest changelog
        // entry by `bun test`). If that version is already published, this is
        // a rebuild without a release and becomes the next revision, v1.6.0-2;
        // a published tag is never overwritten.
        stage('Resolve Image Tag') {
            steps {
                container('build') {
                    withCredentials([string(credentialsId: 'github-token', variable: 'GHCR_TOKEN')]) {
                        sh '''
                            set -eu

                            if [ -n "${FORCED_IMAGE_TAG:-}" ]; then
                                echo "$FORCED_IMAGE_TAG" > "$WORKSPACE/.image-tag"
                                exit 0
                            fi

                            apk add --no-cache curl jq >/dev/null

                            VERSION=$(jq -r '.version' package.json)
                            printf '%s' "$VERSION" \
                                | grep -qE '^[0-9]+[.][0-9]+[.][0-9]+$' || {
                                echo "package.json version '$VERSION' is not MAJOR.MINOR.PATCH" >&2
                                exit 1
                            }
                            BASE="v$VERSION"

                            # The registry API needs its own bearer token.
                            TOKEN=$(curl -fsSL -u "schaerfl:$GHCR_TOKEN" \
                                "https://ghcr.io/token?service=ghcr.io&scope=repository:$IMAGE_NAME:pull" \
                                | jq -r '.token // empty') || TOKEN=""

                            # Never published: 404, empty tag list.
                            TAGS=$(curl -fsSL -H "Authorization: Bearer $TOKEN" \
                                "https://ghcr.io/v2/$IMAGE_NAME/tags/list" \
                                | jq -r '.tags[]?') || TAGS=""

                            if printf '%s\\n' "$TAGS" | grep -qxF "$BASE"; then
                                # Already published: next revision.
                                REV=$(printf '%s\\n' "$TAGS" \
                                    | sed -n "s/^$BASE-\\([0-9][0-9]*\\)$/\\1/p" \
                                    | sort -n | tail -n1) || REV=""
                                echo "$BASE-$(( ${REV:-1} + 1 ))" > "$WORKSPACE/.image-tag"
                            else
                                echo "$BASE" > "$WORKSPACE/.image-tag"
                            fi
                        '''
                    }
                }
                script {
                    env.IMAGE_TAG = readFile("${WORKSPACE}/.image-tag").trim()
                    env.DOCKER_IMAGE = "${env.IMAGE_NAME}:${env.IMAGE_TAG}"
                    echo "🏷️  Publishing ghcr.io/${env.DOCKER_IMAGE} and :latest"
                }
            }
        }

        stage('Build & Publish Docker Image') {
            steps {
                container('build') {
                    // One build pushes both tags (identical digests); a
                    // multi-arch image cannot be loaded locally. The commit is
                    // recorded as an OCI label, not as a tag.
                    sh '''
                        set -eu
                        docker buildx build \
                            --platform "$TARGET_PLATFORM" \
                            -t "ghcr.io/$DOCKER_IMAGE" \
                            -t "ghcr.io/$IMAGE_NAME:latest" \
                            --label "org.opencontainers.image.revision=$GIT_COMMIT_FULL" \
                            --label "org.opencontainers.image.version=$IMAGE_TAG" \
                            --label "org.opencontainers.image.source=https://github.com/schaerfl/stockd" \
                            --push \
                            .
                    '''

                    echo "Pushed ghcr.io/${env.DOCKER_IMAGE}"
                    echo "Pushed ghcr.io/${env.IMAGE_NAME}:latest"
                }
            }
        }

        stage('Verify Image') {
            steps {
                container('build') {
                    script {
                        // Read the manifest back from the registry.
                        sh "docker buildx imagetools inspect ghcr.io/${DOCKER_IMAGE}"
                        sh "docker buildx imagetools inspect ghcr.io/${IMAGE_NAME}:latest"

                        def platforms = sh(
                            script: "docker buildx imagetools inspect ghcr.io/${DOCKER_IMAGE} --format '{{range .Manifest.Manifests}}{{.Platform.OS}}/{{.Platform.Architecture}} {{end}}'",
                            returnStdout: true
                        ).trim()

                        echo "Published platforms: ${platforms}"

                        if (!platforms.contains('arm64')) {
                            error "Image does not contain an arm64 manifest!"
                        }
                    }
                }
            }
        }
    }

    post {
        success {
            echo """
🎉 Pipeline completed successfully!
   Image:    ghcr.io/${DOCKER_IMAGE}
   Latest:   ghcr.io/${env.IMAGE_NAME}:latest
   Commit:   ${env.GIT_COMMIT_SHORT} (recorded as an OCI image label)
   Platform: ${params.TARGET_PLATFORM}
"""
        }
        failure {
            echo "❌ Pipeline failed! Check the logs above for details."
        }
    }
}
