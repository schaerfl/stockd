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
        string(name: 'IMAGE_TAG', defaultValue: 'latest', description: 'Docker image tag (e.g., 1.0, latest)')
        string(name: 'TARGET_PLATFORM', defaultValue: 'linux/arm64', description: 'Platform to build for. The app runs on arm64 while the agent is amd64, so this is a cross build.')
    }

    environment {
        DOCKER_IMAGE = "schaerfl/stockd:${params.IMAGE_TAG}"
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

                    // Capture commit info for tagging
                    env.GIT_COMMIT_SHORT = sh(
                        script: 'git rev-parse --short HEAD',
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
                    echo "Building image:  ghcr.io/${DOCKER_IMAGE} for ${params.TARGET_PLATFORM}"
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

        stage('Build & Publish Docker Image') {
            steps {
                container('build') {
                    // Both tags are pushed in a single buildx invocation: a
                    // cross-arch image cannot be loaded into the local daemon,
                    // so building and pushing are no longer separate stages.
                    sh """
                        docker buildx build \\
                            --platform ${params.TARGET_PLATFORM} \\
                            -t ghcr.io/${DOCKER_IMAGE} \\
                            -t ghcr.io/schaerfl/stockd:sha-${env.GIT_COMMIT_SHORT} \\
                            --push \\
                            .
                    """

                    echo "Pushed ghcr.io/${DOCKER_IMAGE}"
                    echo "Pushed ghcr.io/schaerfl/stockd:sha-${env.GIT_COMMIT_SHORT}"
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
   Commit:   ${env.GIT_COMMIT_SHORT}
   SHA tag:  ghcr.io/schaerfl/stockd:sha-${env.GIT_COMMIT_SHORT}
   Platform: ${params.TARGET_PLATFORM}
"""
        }
        failure {
            echo "❌ Pipeline failed! Check the logs above for details."
        }
    }
}
