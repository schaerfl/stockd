pipeline {
    agent { label 'raspbi-node' }

    parameters {
        string(name: 'IMAGE_TAG', defaultValue: 'latest', description: 'Docker image tag (e.g., 1.0, latest)')
    }

    environment {
        DOCKER_IMAGE = "schaerfl/stockd:${params.IMAGE_TAG}"
        GITHUB_TOKEN = credentials('github-token')
    }

    stages {
        stage('Checkout') {
            steps {
                script {
                    echo "🔄 Pulling latest changes from GitHub repository..."
                    echo "Progress: [██████████░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░] 10%"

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
                    echo "Progress: [████████████████░░░░░░░░░░░░░░░░░░░░░░░░] 20%"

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
                    echo "Dockerfile:      ✅ found"
                    echo "package.json:    ✅ found"
                    echo "Backend entry:   ✅ src/api/server.ts"
                    echo "Frontend entry:  ✅ src/frontend/index.html"
                    echo "Vite config:     ✅ vite.config.ts"
                    echo "Building image:  ghcr.io/${DOCKER_IMAGE}"
                }
            }
        }

        stage('Install dependencies') {
            steps {
                script {
                    echo "📦 Installing dependencies..."
                    echo "Progress: [████████████████████░░░░░░░░░░░░░░░░░░░░] 30%"

                    sh 'bun install --frozen-lockfile'

                    echo "Dependencies installed successfully"
                }
            }
        }

        stage('Lint & type-check') {
            steps {
                script {
                    echo "🔍 Running TypeScript type checks..."
                    echo "Progress: [████████████████████████░░░░░░░░░░░░░░░░] 40%"

                    sh 'bun run type-check'

                    echo "Type checks passed — zero errors"
                }
            }
        }

        stage('Build frontend') {
            steps {
                script {
                    echo "🏗️ Building React frontend with Vite..."
                    echo "Progress: [████████████████████████████░░░░░░░░░░░░] 50%"

                    sh 'bun run build'

                    // Verify build output
                    if (!fileExists('dist/index.html')) {
                        error "Frontend build failed — dist/index.html not found!"
                    }

                    def distSize = sh(
                        script: "du -sh dist/ | cut -f1",
                        returnStdout: true
                    ).trim()
                    echo "Frontend built successfully — dist/ size: ${distSize}"
                }
            }
        }

        stage('Authenticate to ghcr.io') {
            when { branch 'main' }
            steps {
                script {
                    echo "🔐 Logging in to ghcr.io..."
                    echo "Progress: [██████████████████████████████░░░░░░░░░░] 60%"

                    sh """
                        docker login --username schaerfl --password ${GITHUB_TOKEN} ghcr.io
                    """

                    echo "Authenticated to ghcr.io as schaerfl"
                }
            }
        }

        stage('Build Docker Image') {
            when { branch 'main' }
            steps {
                script {
                    echo "🐳 Building Docker image: ghcr.io/${DOCKER_IMAGE}"
                    echo "Progress: [██████████████████████████████████░░░░░░] 70%"

                    // Build with both the param tag and commit SHA tag
                    sh """
                        echo "Building Docker image with context: ${WORKSPACE}"
                        echo "Using Dockerfile: Dockerfile"
                        docker build --no-cache \
                            -t ghcr.io/${DOCKER_IMAGE} \
                            -t ghcr.io/schaerfl/stockd:sha-${env.GIT_COMMIT_SHORT} \
                            .
                    """

                    echo "Docker image built with tags:"
                    echo "  - ghcr.io/${DOCKER_IMAGE}"
                    echo "  - ghcr.io/schaerfl/stockd:sha-${env.GIT_COMMIT_SHORT}"
                }
            }
        }

        stage('Publish Docker Image') {
            when { branch 'main' }
            steps {
                script {
                    echo "🚀 Publishing Docker image to ghcr.io..."
                    echo "Progress: [█████████████████████████████████████░░░] 85%"

                    // Push both tags
                    sh """
                        docker push ghcr.io/${DOCKER_IMAGE}
                        docker push ghcr.io/schaerfl/stockd:sha-${env.GIT_COMMIT_SHORT}
                    """

                    echo "Pushed ghcr.io/${DOCKER_IMAGE}"
                    echo "Pushed ghcr.io/schaerfl/stockd:sha-${env.GIT_COMMIT_SHORT}"
                }
            }
        }

        stage('Verify Image') {
            steps {
                script {
                    echo "✅ Verifying built Docker image..."
                    echo "Progress: [████████████████████████████████████████] 100%"

                    def imageExists = sh(
                        script: "docker images -q ghcr.io/${DOCKER_IMAGE}",
                        returnStdout: true
                    ).trim()

                    if (imageExists) {
                        echo "Docker image ghcr.io/${DOCKER_IMAGE} built and pushed successfully!"
                        sh "docker images ghcr.io/schaerfl/stockd"

                        // Get image details
                        def imageInfo = sh(
                            script: "docker inspect ghcr.io/${DOCKER_IMAGE} --format='{{.Size}}'",
                            returnStdout: true
                        ).trim()
                        def imageSizeMB = (imageInfo.toLong() / 1024 / 1024).round(2)
                        echo "Image size: ${imageSizeMB} MB"

                        // Show image architecture
                        def imageArch = sh(
                            script: "docker inspect ghcr.io/${DOCKER_IMAGE} --format='{{.Architecture}}'",
                            returnStdout: true
                        ).trim()
                        echo "Architecture: ${imageArch}"
                    } else {
                        error "Docker image ghcr.io/${DOCKER_IMAGE} was not created successfully!"
                    }
                }
            }
        }
    }

    post {
        success {
            echo """
🎉 Pipeline completed successfully!
   Image:  ghcr.io/${DOCKER_IMAGE}
   Commit: ${env.GIT_COMMIT_SHORT}
   SHA tag: ghcr.io/schaerfl/stockd:sha-${env.GIT_COMMIT_SHORT}
"""
        }
        failure {
            echo "❌ Pipeline failed! Check the logs above for details."
        }
        cleanup {
            echo "🧹 Cleaning up workspace and dangling images..."
            sh 'docker image prune -f || true'
            cleanWs()
        }
    }
}
