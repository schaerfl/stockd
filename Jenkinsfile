pipeline {
    // The Docker daemon lives here, not in the Helm chart: a privileged dind
    // container is created only while this job builds, and jobs that never
    // touch Docker get a plain agent pod with no daemon at all.
    //
    // inheritFrom pulls in the default template from the controller (jnlp
    // container, workspace volume, node placement). nodeSelector is repeated
    // explicitly so a broken inherit can never land on the wrong architecture.
    //
    // dind is reachable on localhost because containers in a pod share a
    // network namespace, so the daemon never leaves the pod - which is why
    // plain TCP with TLS off is acceptable.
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
      # dockerd is invoked directly rather than via dockerd-entrypoint.sh: the
      # entrypoint generates TLS certs and then serves 2376 only, which the
      # build container could not reach without those certs.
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
    # Per-pod image store: every build starts with a cold layer cache.
    - name: docker-graph
      emptyDir: {}
'''
        }
    }

    parameters {
        string(name: 'IMAGE_TAG', defaultValue: '', description: 'Leave empty to auto-increment: the highest numeric tag in ghcr.io is looked up and 1 is added. Set a value only to force a specific tag. :latest is always published as well.')
        string(name: 'TARGET_PLATFORM', defaultValue: 'linux/arm64,linux/amd64', description: 'Platforms to build for. Multi-arch, so one image runs on arm64 and amd64 hosts. amd64 builds natively on the agent; arm64 is a qemu cross build.')
    }

    environment {
        IMAGE_NAME = "schaerfl/stockd"
        TARGET_PLATFORM = "${params.TARGET_PLATFORM}"
        // Empty unless the build was started with an explicit tag; the resolve
        // stage skips the registry lookup when it is set.
        FORCED_IMAGE_TAG = "${params.IMAGE_TAG}"
        // IMAGE_TAG and DOCKER_IMAGE are filled in by the 'Resolve Image Tag'
        // stage, which needs the registry to answer first.
    }

    stages {
        stage('Checkout') {
            steps {
                script {
                    echo "🔄 Pulling latest changes from GitHub repository..."

                    // Clean workspace and clone fresh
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

                    // Commit info is recorded as image metadata, not as a tag —
                    // see the OCI labels on the buildx invocation below.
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
                    echo "🔍 Validating project structure..."

                    if (!fileExists('Dockerfile')) {
                        error "Dockerfile not found in repository root!"
                    }

                    if (!fileExists('package.json')) {
                        error "package.json not found — not a valid Stockd project!"
                    }

                    if (!fileExists('src/api/server.ts')) {
                        error "Backend entry point src/api/server.ts not found!"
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

                        # dind starts alongside the agent, so the daemon may not
                        # be listening yet when the first step runs.
                        for _ in $(seq 1 60); do
                            docker info >/dev/null 2>&1 && break
                            sleep 2
                        done
                        docker info >/dev/null

                        # Register qemu handlers so an amd64 agent can execute
                        # the arm64 RUN steps in the Dockerfile.
                        docker run --privileged --rm tonistiigi/binfmt --install arm64

                        # Cross-platform builds need the docker-container
                        # driver; the default driver only builds for the
                        # daemon's own architecture.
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

        // The build number is not usable as an image tag: job seeding recreates
        // the job and resets it. The registry is the only place that remembers
        // what was published, so the next tag is derived from it.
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

                            # docker login does not help here: the registry API
                            # needs its own bearer token, exchanged for the PAT.
                            TOKEN=$(curl -fsSL -u "schaerfl:$GHCR_TOKEN" \
                                "https://ghcr.io/token?service=ghcr.io&scope=repository:$IMAGE_NAME:pull" \
                                | jq -r '.token // empty') || TOKEN=""

                            # A package that has never been published 404s here;
                            # an empty tag list then starts the numbering at 1.
                            TAGS=$(curl -fsSL -H "Authorization: Bearer $TOKEN" \
                                "https://ghcr.io/v2/$IMAGE_NAME/tags/list" \
                                | jq -r '.tags[]?') || TAGS=""

                            # Only plain integer tags take part; :latest and any
                            # legacy sha- tags are ignored by the grep.
                            HIGHEST=$(printf '%s\\n' "$TAGS" | grep -E '^[0-9]+$' | sort -n | tail -n1) || HIGHEST=""

                            echo "$(( ${HIGHEST:-0} + 1 ))" > "$WORKSPACE/.image-tag"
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
                    // Both tags are pushed in a single buildx invocation: a
                    // cross-arch image cannot be loaded into the local daemon,
                    // so building and pushing are no longer separate stages.
                    // One build also keeps the tags on identical digests.
                    //
                    // The commit is recorded as OCI metadata rather than as a
                    // sha- tag, so provenance survives without cluttering the
                    // registry with a tag per build:
                    //   docker buildx imagetools inspect --format \
                    //     '{{json .Image}}' ghcr.io/schaerfl/stockd:<tag>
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
                        echo "✅ Verifying published image manifest..."

                        // Reads the manifest back from ghcr.io. `docker images`
                        // would report nothing here - a --push build never
                        // populates the local image store.
                        sh "docker buildx imagetools inspect ghcr.io/${DOCKER_IMAGE}"
                        sh "docker buildx imagetools inspect ghcr.io/${IMAGE_NAME}:latest"

                        def platforms = sh(
                            script: "docker buildx imagetools inspect ghcr.io/${DOCKER_IMAGE} --format '{{range .Manifest.Manifests}}{{.Platform.OS}}/{{.Platform.Architecture}} {{end}}'",
                            returnStdout: true
                        ).trim()

                        echo "Published platforms: ${platforms}"

                        if (!platforms.contains('arm64')) {
                            error "Image does not contain an arm64 manifest — it would fail to start on arm64 hosts!"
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
