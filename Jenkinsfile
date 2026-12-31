pipeline {
    agent any

    options {
        timestamps()
        timeout(time: 60, unit: 'MINUTES')
    }

    tools {
        maven 'Maven'
    }

    parameters {
        booleanParam(name: 'CI_SMOKE_FAIL', defaultValue: false,
            description: 'Force a failure after the integration stack is up (cleanup smoke test)')
        string(name: 'VITEST_MAX_WORKERS', defaultValue: '4',
            description: 'Maximum Vitest workers for the frontend suite; default 4 favors throughput over single-build latency; empty uses the runner default')
        string(name: 'INTEGRATION_SHARDS', defaultValue: '4',
            description: 'Integration test shards (empty/4 default, 1, 2 or 4); 2 for the 10-way fallback')
        booleanParam(name: 'REGISTRY_SMOKE_PUSH', defaultValue: false,
            description: 'Push the built agent image to the Gitea container registry as a smoke test')
        booleanParam(name: 'REGISTRY_RELEASE', defaultValue: false,
            description: 'Build and push all release images and archive the deployment package ZIP')
        string(name: 'RELEASE_TAG', defaultValue: '',
            description: 'Release tag for Registry Release Package (empty = 12-char git SHA; allowed [A-Za-z0-9._-])')
    }

    environment {
        VIBECODE_CI = 'true'
        VIBECODE_CI_JOB = "${JOB_NAME}"
        VIBECODE_CI_BUILD = "${BUILD_NUMBER}"
        POSTGRES_PASSWORD = 'changeme'
        JWT_SECRET = 'jenkins-ci-secret-for-testing-purposes-2026'
        ENCRYPTION_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef'
        // Sanitize branch name: only lowercase alphanumeric + hyphens allowed by docker compose
        // Collapse consecutive hyphens and trim leading/trailing hyphens for clean names
        // The hash keeps sanitized-but-distinct names (team/a vs team-a)
        // from collapsing to the same Compose project name.
        JOB_SLUG = "ci-${JOB_NAME.toLowerCase().replaceAll('[^a-z0-9-]', '-').replaceAll('-+', '-').replaceAll('^-|-$', '')}-${JOB_NAME.hashCode()}"
        // Include the job identity: build numbers are unique only within a job,
        // so branch+build alone can collide across jobs on a shared daemon.
        COMPOSE_PROJECT_NAME = "vibecode-${BRANCH_NAME.toLowerCase().replaceAll('[^a-z0-9-]', '-').replaceAll('-+', '-').replaceAll('^-|-$', '')}-${JOB_SLUG}-${BUILD_NUMBER}"
        // DATABASE_URL removed — docker-compose.yml sets it to postgres:5432 for the API container.
        // Integration tests set their own DATABASE_URL pointing to localhost:5432 (published port).
        // DOCKER_COMPOSE_FILE avoids Groovy interpreting hyphens in triple-quoted strings
        DOCKER_COMPOSE_FILE = 'docker-compose.yml'
    }

    stages {
        // Code/config/CI changes run the full pipeline. A planning/docs-only
        // PR runs the classification plus the planning and diff checks; an
        // unknown base or any non-doc path falls back to the full pipeline.
        stage('Classify Changes') {
            steps {
                script {
                    env.DOCS_ONLY = 'false'
                    if (env.CHANGE_ID && env.CHANGE_TARGET) {
                        try {
                            sh '''
                                set -eu
                                export GIT_TERMINAL_PROMPT=0
                                target="${CHANGE_TARGET}"
                                if ! git rev-parse --verify "origin/${target}" >/dev/null 2>&1; then
                                    git fetch --no-tags --depth=1 origin "+refs/heads/${target}:refs/remotes/origin/${target}"
                                fi
                                git diff --no-renames --name-only "origin/${target}" HEAD > .ci-changed-files
                            '''
                            def changed = sh(
                                script: 'cat .ci-changed-files',
                                returnStdout: true
                            ).trim()
                            if (changed) {
                                def kind = sh(
                                    script: 'bash scripts/ci-docs-only.sh .ci-changed-files',
                                    returnStdout: true
                                ).trim()
                                if (kind == 'docs') {
                                    env.DOCS_ONLY = 'true'
                                }
                            }
                        } catch (Exception e) {
                            echo "Change classification failed (${e.getMessage()}); running the full pipeline."
                            env.DOCS_ONLY = 'false'
                        }
                    }
                    echo "Docs-only pipeline: ${env.DOCS_ONLY}"
                }
            }
        }

        stage('Planning Check') {
            steps {
                nodejs('Node') {
                    sh 'node planning/check-planning.js'
                    sh 'node planning/check-templates.js'
                    sh 'node planning/check-claims.js'
                    sh 'node --test planning/check-claims.test.js'
                    sh 'node --test planning/check-planning.test.js'
                    sh 'node --test planning/verify-matrix.test.js'
                }
            }
        }

        stage('Docs Check') {
            when { expression { env.DOCS_ONLY == 'true' } }
            steps {
                sh 'git diff --check "origin/${CHANGE_TARGET}" HEAD'
            }
        }

        stage('Setup') {
            when { expression { env.DOCS_ONLY != 'true' } }
            steps {
                script {
                    nodejs('Node') {
                        dir('backend') {
                            sh 'npm ci --prefer-offline --no-audit --no-fund'
                        }
                    }
                    nodejs('Node') {
                        dir('frontend') {
                            sh 'npm ci --prefer-offline --no-audit --no-fund'
                        }
                    }
                }
            }
        }

        stage('Generated API') {
            when { expression { env.DOCS_ONLY != 'true' } }
            steps {
                nodejs('Node') {
                    // Sequential: codegen deletes and recreates the tracked client,
                    // so it must not run beside stages that read those files.
                    sh 'bash scripts/check-generated-api.sh'
                }
            }
        }

        // Independent checks run concurrently. Coverage commands execute the
        // full unit suites, so there is no separate unit-test invocation.
        stage('Checks') {
            when { expression { env.DOCS_ONLY != 'true' } }
            parallel {
                stage('Backend') {
                    steps {
                        nodejs('Node') {
                            dir('backend') {
                                sh 'npm run lint'
                                sh 'node --check src/index.js'
                                sh 'bash integration-test/helpers_unit.test.sh'
                                sh 'npm run test:coverage'
                            }
                        }
                    }
                }
                stage('Frontend') {
                    steps {
                        nodejs('Node') {
                            dir('frontend') {
                                sh 'npm run lint'
                                sh 'npm run typecheck'
                                script {
                                    def maxWorkers = params.VITEST_MAX_WORKERS?.trim()
                                    // Vitest defaults minThreads to the host CPU count; pin it
                                    // below maxWorkers or the pool rejects the config.
                                    sh "npm test -- --run --coverage${maxWorkers ? ' --maxWorkers=' + maxWorkers + ' --minWorkers=1' : ''}"
                                }
                                sh 'npm run build'
                            }
                        }
                    }
                }
                stage('Contract Test') {
                    steps {
                        nodejs('Node') {
                            dir('frontend') {
                                // Setup already installed node_modules; do not
                                // reinstall just for the contract test.
                                sh './node_modules/.bin/vitest --run src/__tests__/api-contract.test.ts'
                            }
                        }
                    }
                }
                stage('Eval Regression Gate') {
                    when { expression { env.DOCS_ONLY != 'true' } }
                    steps {
                        nodejs('Node') {
                            // Fixed committed fixtures plus the hermetic contract
                            // tests; no build parameters or report contents are
                            // echoed, and eval-gate.sh prints only bounded metrics.
                            sh '''#!/bin/sh
                                set -eu
                                set +x
                                bash scripts/eval-gate.test.sh
                                EVAL_MAX_PASS_RATE_DROP=0.05 EVAL_MAX_COST_INCREASE=0.20 bash scripts/eval-gate.sh --baseline scripts/fixtures/eval-gate/baseline.json --candidate scripts/fixtures/eval-gate/candidate.json
                            '''
                        }
                    }
                }
                stage('Scripts Policy') {
                    steps {
                        nodejs('Node') {
                            sh 'bash scripts/env-migrate.test.sh'
                            sh 'bash scripts/check-env-policy.test.sh'
                            sh 'node scripts/check-env-policy.js'
                        }
                    }
                }
                stage('Agent') {
                    steps {
                        dir('agent') {
                            // Package once: this runs the tests and builds the
                            // shaded JAR in a single Maven invocation.
                            sh 'mvn -B -ntp package -q'
                            // The harness adds Node/OpenCode to the runtime image; a JAR
                            // build alone does not validate that stage. Resolve the
                            // selected daemon in this shell; the export does not carry
                            // across sh steps. --load requires a buildx-capable CLI
                            // (Docker 23+; CI runs Docker 29).
                            sh '''
                                . scripts/sandbox-ci-env.sh
                                echo "Agent image build DOCKER_HOST=$DOCKER_HOST"
                                docker build --load \
                                    --label "com.vibecode.ci=${VIBECODE_CI:-false}" \
                                    --label "com.vibecode.ci.job=${VIBECODE_CI_JOB:-}" \
                                    --label "com.vibecode.ci.build=${VIBECODE_CI_BUILD:-}" \
                                    -t vibecode-agent:ci \
                                    -t "vibecode-agent:${BUILD_NUMBER}" \
                                    .
                            '''
                        }
                    }
                }
            }
        }

        stage('Registry Smoke Push') {
            when { expression { env.DOCS_ONLY != 'true' && params.REGISTRY_SMOKE_PUSH } }
            steps {
                script {
                    // Registry host, repository and credential ID are fixed,
                    // trusted values. Never source them from build parameters:
                    // an arbitrary credential ID or login host would expose
                    // Jenkins secrets or send the bound token to an attacker.
                    def registryUrl = '192.168.3.51:3300'
                    def registryRepository = 'gitadmin/vibecode-agent'
                    withCredentials([usernamePassword(
                        credentialsId: 'gitea-registry',
                        usernameVariable: 'REGISTRY_USER',
                        passwordVariable: 'REGISTRY_PASSWORD'
                    )]) {
                        withEnv([
                            "REGISTRY_URL=${registryUrl}",
                            "REGISTRY_REPOSITORY=${registryRepository}"
                        ]) {
                            sh '''#!/bin/sh
                                set -eu
                                . agent/scripts/sandbox-ci-env.sh
                                cfg="$(mktemp -d)"
                                trap 'rm -rf "$cfg"' EXIT
                                export DOCKER_CONFIG="$cfg"
                                printf '%s' "$REGISTRY_PASSWORD" | docker login "$REGISTRY_URL" -u "$REGISTRY_USER" --password-stdin
                                image="$REGISTRY_URL/$REGISTRY_REPOSITORY:smoke-${BUILD_NUMBER}"
                                docker tag vibecode-agent:ci "$image"
                                docker push "$image"
                                echo "Pushed $image"
                            '''
                        }
                    }
                }
            }
        }

        stage('Cypress') {
            when { expression { env.DOCS_ONLY != 'true' } }
            steps {
                script {
                    // The API needs the same secrets as the Integration stage.
                    sh """
                        cat > .env <<EOF
POSTGRES_PASSWORD=${POSTGRES_PASSWORD}
JWT_SECRET=${JWT_SECRET}
ENCRYPTION_KEY=${ENCRYPTION_KEY}
PGADMIN_PASSWORD=changeme
EOF
                    """

                    sh "DOCKER_HOST=\$DOCKER_HOST docker compose -f \${DOCKER_COMPOSE_FILE} -f docker-compose.e2e.yml down -v --remove-orphans || true"
                    sh "DOCKER_HOST=\$DOCKER_HOST docker compose -f \${DOCKER_COMPOSE_FILE} -f docker-compose.e2e.yml up -d --build"

                    // Wait for the API and frontend health checks before Cypress
                    // starts seeding users through the API.
                    def ready = false
                    for (int i = 0; i < 30; i++) {
                        def healthFormat = '{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}'
                        def apiHealth = sh(
                            script: "DOCKER_HOST=\$DOCKER_HOST docker inspect --format '${healthFormat}' \$(DOCKER_HOST=\$DOCKER_HOST docker compose -f \${DOCKER_COMPOSE_FILE} -f docker-compose.e2e.yml ps -q api) 2>/dev/null || echo starting",
                            returnStdout: true
                        ).trim()
                        def frontendHealth = sh(
                            script: "DOCKER_HOST=\$DOCKER_HOST docker inspect --format '${healthFormat}' \$(DOCKER_HOST=\$DOCKER_HOST docker compose -f \${DOCKER_COMPOSE_FILE} -f docker-compose.e2e.yml ps -q frontend) 2>/dev/null || echo starting",
                            returnStdout: true
                        ).trim()
                        if (apiHealth == 'healthy' && frontendHealth == 'healthy') {
                            ready = true
                            break
                        }
                        echo "Cypress stack not ready (api=${apiHealth}, frontend=${frontendHealth})"
                        sleep(time: 3, unit: 'SECONDS')
                    }
                    if (!ready) {
                        sh "DOCKER_HOST=\$DOCKER_HOST docker compose -f \${DOCKER_COMPOSE_FILE} -f docker-compose.e2e.yml logs --tail=100 || true"
                        error('Cypress E2E stack failed to become healthy')
                    }

                    // Build the runner from the frontend context instead of
                    // bind-mounting the workspace: the Docker daemon behind
                    // DOCKER_HOST does not share the Jenkins workspace path.
                    sh "DOCKER_HOST=\$DOCKER_HOST docker compose -f \${DOCKER_COMPOSE_FILE} -f docker-compose.e2e.yml --profile e2e build cypress"
                    sh "DOCKER_HOST=\$DOCKER_HOST docker compose -f \${DOCKER_COMPOSE_FILE} -f docker-compose.e2e.yml --profile e2e run --rm --no-deps cypress"
                    sh "DOCKER_HOST=\$DOCKER_HOST docker compose -f \${DOCKER_COMPOSE_FILE} -f docker-compose.e2e.yml --profile e2e run --rm --no-deps cypress --component"
                }
            }
            post {
                always {
                    // Retain the Cypress e2e image for the next build's layer
                    // cache. The per-build --build-images cleanup keeps its
                    // :latest alias; the scheduled --orphans GC removes old
                    // Compose project images after CI_IMAGE_GRACE_HOURS
                    // (BP-135 decision 8).
                    sh "DOCKER_HOST=\$DOCKER_HOST docker compose -f \${DOCKER_COMPOSE_FILE} -f docker-compose.e2e.yml down -v --remove-orphans || true"
                }
            }
        }

        stage('Sandbox Integration') {
            when { expression { env.DOCS_ONLY != 'true' } }
            steps {
                dir('agent') {
                    // Build the real sandbox and proxy images and run the
                    // Docker acceptance suite against them (D13). The helper
                    // selects the same daemon for the build, the test and the
                    // later scan, and maps the Jenkins workspace to the path
                    // the Docker host can bind-mount.
                    sh '''
                        set -e
                        # WORKSPACE is normally exported by Jenkins; fall back
                        # to the parent of dir('agent') when it is absent.
                        export WORKSPACE="${WORKSPACE:-$(cd .. && pwd)}"
                        . scripts/sandbox-ci-env.sh
                        export SANDBOX_IT_BUILD=1
                        IT_ROOT="$WORKSPACE/target/sandbox-it"
                        HOST_IT_ROOT="$SANDBOX_CI_HOST_WORKSPACE/target/sandbox-it"
                        mkdir -p "$IT_ROOT"
                        export SANDBOX_CONTAINER_WORKSPACE_ROOT="$IT_ROOT"
                        export SANDBOX_HOST_WORKSPACE_ROOT="$HOST_IT_ROOT"
                        export SANDBOX_IT_WORKSPACE_ROOT="$IT_ROOT"
                        echo "Sandbox integration workspace: $IT_ROOT -> $HOST_IT_ROOT"
                        export SANDBOX_IT_IMAGE=vibecode-agent-sandbox:ci
                        export SANDBOX_IT_PROXY_IMAGE=vibecode-sandbox-proxy:ci
                        export SANDBOX_IT_BUILD_TAG="$BUILD_NUMBER"
                        export SANDBOX_IT_NETWORK_IMAGE="$SANDBOX_IT_IMAGE"
                        export SANDBOX_IT_NETWORK=1
                        bash scripts/sandbox-integration-test.sh
                    '''
                }
            }
        }

        stage('Sandbox Supply Chain') {
            when { expression { env.DOCS_ONLY != 'true' } }
            steps {
                dir('agent') {
                    sh 'bash scripts/sandbox-image-security.sh --check-pins'
                    // SBOM/scan tools are optional on the Jenkins agent. The
                    // digest-pin check above is always enforced; set
                    // SANDBOX_SCAN_REQUIRED=1 on a runner with syft/trivy or
                    // grype to make the scan mandatory.
                    sh '''
                        . scripts/sandbox-ci-env.sh
                        if command -v syft >/dev/null 2>&1 \
                            && { command -v trivy >/dev/null 2>&1 || command -v grype >/dev/null 2>&1; }; then
                            # Agent and Sandbox Integration built these images
                            # on this daemon. Scan every image the harness
                            # runs, not only the repo sandbox image: the
                            # supervisor and the trusted egress proxy are part
                            # of the same boundary.
                            for image in vibecode-agent:ci vibecode-agent-sandbox:ci vibecode-sandbox-proxy:ci; do
                                bash scripts/sandbox-image-security.sh \
                                    --sbom-and-scan "$image"
                            done
                        elif [ "${SANDBOX_SCAN_REQUIRED:-0}" = "1" ]; then
                            echo "SBOM/scan tools are required but syft/trivy/grype is missing" >&2
                            exit 1
                        else
                            echo "syft/trivy/grype not installed; SBOM/scan skipped (pin check passed)"
                        fi
                    '''
                    archiveArtifacts artifacts: 'target/sbom/**', allowEmptyArchive: true
                }
            }
        }

        stage('Integration Tests') {
            when { expression { env.DOCS_ONLY != 'true' } }
            steps {
                nodejs('Node') {
                    script {
                        // Capture the daemon that owns the integration Compose
                        // project. This is a pipeline variable, not a
                        // workspace file, so a build cannot redirect cleanup.
                        def daemon = sh(script: '''
                            . agent/scripts/sandbox-ci-env.sh >/dev/null
                            echo "$DOCKER_HOST"
                            docker info --format '{{.ID}}'
                        ''', returnStdout: true).trim().readLines()
                        if (daemon.size() < 2 || !daemon[0]?.trim() || !daemon[1]?.trim()) {
                            error("Could not capture the integration-test Docker daemon")
                        }
                        env.DOCKER_HOST = daemon[0].trim()
                        env.CI_DOCKER_HOST = daemon[0].trim()
                        env.CI_DOCKER_DAEMON_ID = daemon[1].trim()
                        echo "Integration-test daemon: ${env.CI_DOCKER_HOST} (${env.CI_DOCKER_DAEMON_ID})"

                        // Write .env for docker compose
                        sh """
                            cat > .env <<EOF
POSTGRES_PASSWORD=${POSTGRES_PASSWORD}
JWT_SECRET=${JWT_SECRET}
ENCRYPTION_KEY=${ENCRYPTION_KEY}
PGADMIN_PASSWORD=changeme
EOF
                        """

                        // Diagnostic logging for Docker/docker compose connectivity
                        sh 'bash scripts/jenkins-docker-diagnose.sh'

                        // Fix DOCKER_HOST: Jenkins agent container may not resolve docker-socket-proxy
                        // via Docker's internal DNS (127.0.0.11). Go's net.Resolver (used by docker compose)
                        // uses getent which queries Docker DNS, not the system resolver.
                        // Multi-strategy discovery: DNS -> docker exec -> docker network inspect -> DOCKER_HOST_FALLBACK -> error.
                        sh '''
                            echo "=== DOCKER HOST RESOLUTION FIX ==="
                            ORIGINAL_HOST=$DOCKER_HOST
                            if echo "$ORIGINAL_HOST" | grep -q "^tcp://"; then
                                HOSTNAME=$(echo "$ORIGINAL_HOST" | sed "s|tcp://||; s|:.*||")
                                PORT=$(echo "$ORIGINAL_HOST" | sed "s|.*:||")
                                echo "Original DOCKER_HOST: $ORIGINAL_HOST (host=$HOSTNAME, port=$PORT)"

                                # Strategy 1: DNS resolution with getent (used by Go runtime / docker compose)
                                IP=$(getent hosts "$HOSTNAME" 2>/dev/null | awk '{print $1}')
                                if [ -n "$IP" ]; then
                                    echo "Strategy 1 SUCCESS: Resolved $HOSTNAME to $IP via getent"
                                    export DOCKER_HOST="tcp://$IP:$PORT"
                                else
                                    echo "Strategy 1 FAILED: getent cannot resolve $HOSTNAME"
                                    # Strategy 2: Get IP from inside the container via docker exec
                                    echo "Strategy 2: Trying docker exec to get IP..."
                                    IP=$(docker exec "$HOSTNAME" hostname -I 2>/dev/null | awk '{print $1}')
                                    if [ -n "$IP" ]; then
                                        echo "Strategy 2 SUCCESS: Discovered $HOSTNAME IP=$IP via docker exec"
                                        export DOCKER_HOST="tcp://$IP:$PORT"
                                    else
                                        echo "Strategy 2 FAILED: docker exec could not get IP"
                                    fi

                                    # Strategy 3: Discover IP via docker network inspect
                                    if [ -z "$IP" ]; then
                                        echo "Strategy 3: Trying docker network inspect..."
                                        NETWORK=$(docker inspect "$HOSTNAME" --format '{{(index .NetworkSettings.Networks (index .NetworkSettings.Networks 0)).Name}}' 2>/dev/null)
                                        if [ -n "$NETWORK" ]; then
                                            echo "  Network: $NETWORK"
                                            IP=$(docker network inspect "$NETWORK" --format '{{range .Containers}}{{if eq .Name "'"$HOSTNAME"'\"}}{{.IPv4Address}}{{end}}{{end}}' 2>/dev/null | sed 's|/.*||')
                                            if [ -n "$IP" ]; then
                                                echo "Strategy 3 SUCCESS: Discovered $HOSTNAME IP=$IP via docker network inspect"
                                                export DOCKER_HOST="tcp://$IP:$PORT"
                                            else
                                                echo "  No IP found via network inspect"
                                                echo "  All containers on $NETWORK:"
                                                docker network inspect "$NETWORK" --format '{{range .Containers}}{{.Name}}: {{.IPv4Address}}{{"\n"}}{{end}}' 2>/dev/null | sed 's/^/    /'
                                            fi
                                        else
                                            echo "Strategy 3 SKIPPED: Cannot determine network"
                                        fi
                                    fi

                                    # Strategy 4: Fall back to DOCKER_HOST_FALLBACK env var
                                    if [ -z "$IP" ]; then
                                        if [ -n "$DOCKER_HOST_FALLBACK" ]; then
                                            echo "Strategy 4: Using DOCKER_HOST_FALLBACK=$DOCKER_HOST_FALLBACK"
                                            export DOCKER_HOST="$DOCKER_HOST_FALLBACK"
                                        else
                                            echo "Strategy 4 SKIPPED: DOCKER_HOST_FALLBACK not set"
                                            echo ""
                                            echo "=========================================="
                                            echo "  DOCKER DNS RESOLUTION FAILURE"
                                            echo "=========================================="
                                            echo ""
                                            echo "docker-socket-proxy is not resolvable via Docker DNS (127.0.0.11)."
                                            echo "All discovery strategies failed."
                                            echo ""
                                            echo "To fix, set DOCKER_HOST_FALLBACK in Jenkins environment:"
                                            echo "  1. Find the IP on the Docker host:"
                                            echo "     docker exec docker-socket-proxy hostname -I"
                                            echo "  2. Add to Jenkins container environment:"
                                            echo "     DOCKER_HOST_FALLBACK=tcp://<IP>:2375"
                                            echo ""
                                        fi
                                    fi
                                fi
                            fi
                            echo "Final DOCKER_HOST: $DOCKER_HOST"
                            echo "=== END DOCKER HOST RESOLUTION FIX ==="
                         '''
                          sh '''
                             echo "=== Cleaning up containers from previous runs ==="
                             PROJECT_NAME="\${COMPOSE_PROJECT_NAME}"
                             echo "Target project: \$PROJECT_NAME"
                             
                             # Remove only stopped containers matching the project name
                             # (avoid killing running containers from a still-active build)
                             STOPPED_COUNT=0
                             for cid in \$(docker ps -aq --filter "name=\${PROJECT_NAME}" --filter "status=exited" --filter "status=created" 2>/dev/null); do
                                 NAME=\$(docker inspect --format='{{.Name}}' "\$cid" 2>/dev/null | sed 's,^/,,')
                                 echo "Removing stopped container: \$NAME (\$cid)"
                                 STOPPED_COUNT=\$((STOPPED_COUNT + 1))
                             done
                             
                             if [ "\$STOPPED_COUNT" -gt 0 ]; then
                                 DOCKER_HOST=\$DOCKER_HOST docker rm \$(docker ps -aq --filter "name=\${PROJECT_NAME}" --filter "status=exited" --filter "status=created" 2>/dev/null) 2>/dev/null || true
                                 echo "Previous stopped containers removed (\$STOPPED_COUNT)."
                             else
                                 echo "No previous stopped containers found for project \$PROJECT_NAME."
                             fi
                             
                             # Also clean up stopped containers from other projects older than 1 hour
                             echo "Cleaning up old stopped containers (older than 1 hour)..."
                             STALE_STOPPED=""
                             for cid in \$(docker ps -aq --filter "status=exited" --filter "status=created" 2>/dev/null); do
                                 CREATED=\$(docker inspect --format='{{.Created}}' "\$cid" 2>/dev/null)
                                 if [ -n "\$CREATED" ]; then
                                     CREATED_EPOCH=\$(date -d "\$CREATED" +%s 2>/dev/null || echo 0)
                                     NOW_EPOCH=\$(date +%s)
                                     AGE_HOURS=\$(( (NOW_EPOCH - CREATED_EPOCH) / 3600 ))
                                     if [ "\$AGE_HOURS" -ge 1 ]; then
                                         NAME=\$(docker inspect --format='{{.Name}}' "\$cid" 2>/dev/null | sed 's,^/,,')
                                         if echo "\$NAME" | grep -qiE "jenkins|docker-socket-proxy"; then
                                             echo "Skipping infrastructure container: \$NAME"
                                         else
                                             echo "Removing old stopped container: \$NAME (\$AGE_HOURS hours old)"
                                             STALE_STOPPED="\$STALE_STOPPED \$cid"
                                         fi
                                     fi
                                 fi
                             done
                             STALE_STOPPED=\$(echo "\$STALE_STOPPED" | xargs)
                             if [ -n "\$STALE_STOPPED" ]; then
                                 DOCKER_HOST=\$DOCKER_HOST docker rm \$STALE_STOPPED 2>/dev/null || true
                                 echo "Old stopped containers removed."
                             fi
                         '''

                        // Build infra (production compose) + test service
                        // Explicitly pass DOCKER_HOST to docker compose — Go plugin sometimes
                        // doesn't inherit DOCKER_HOST from Jenkins agent environment
                        sh '''
                            echo "=== PRE-COMPOSE DOCKER HOST ==="
                            echo "DOCKER_HOST=$DOCKER_HOST"
                            if echo "$DOCKER_HOST" | grep -q "://.*:"; then
                                HOST=$(echo "$DOCKER_HOST" | sed "s|tcp://||; s|:.*||")
                                echo "Extracted hostname: $HOST"
                                echo "DNS lookup result:"
                                getent hosts "$HOST" 2>&1 || echo "FAILED: $HOST not resolvable"
                                echo "==============================="
                            fi
                        '''
                        sh "DOCKER_HOST=\$DOCKER_HOST docker compose -f \${DOCKER_COMPOSE_FILE} down -v --remove-orphans || true"
                        
                        sh "DOCKER_HOST=\$DOCKER_HOST docker compose -f \${DOCKER_COMPOSE_FILE} -f docker-compose.test.yml build"
                        sh "DOCKER_HOST=\$DOCKER_HOST docker compose -f \${DOCKER_COMPOSE_FILE} up -d"

                        // Wait for infra to be ready (10 attempts, 6s apart; fail after 60s)
                        // docker-compose has start_period: 30s for API health check + migrate runs DB migrations
                        // 60s gives enough time for cold starts with migrations
                        def ready = false
                        def elapsed = 0
                        def checks = 0
                        while (elapsed < 60 && checks < 10) {
                            sleep(time: 6, unit: 'SECONDS')
                            elapsed += 6
                            checks++
                            def ps = sh(
                                script: "DOCKER_HOST=\$DOCKER_HOST docker compose -f \${DOCKER_COMPOSE_FILE} ps --format \"{{.Name}} {{.Status}}\" 2>/dev/null",
                                returnStdout: true
                            )
                            def apiUp = sh(
                                script: "DOCKER_HOST=\$DOCKER_HOST docker compose -f \${DOCKER_COMPOSE_FILE} ps --format '{{.Name}} {{.Status}}' 2>/dev/null | grep -q '${COMPOSE_PROJECT_NAME}-api.*Up'",
                                returnStatus: true
                            ) == 0
                            def pgUp = sh(
                                script: "DOCKER_HOST=\$DOCKER_HOST docker compose -f \${DOCKER_COMPOSE_FILE} ps --format '{{.Name}} {{.Status}}' 2>/dev/null | grep -q '${COMPOSE_PROJECT_NAME}-postgres.*Up'",
                                returnStatus: true
                            ) == 0
                            if (apiUp && pgUp) {
                                ready = true
                                break
                            }
                            echo "Service check attempt ${checks}/10 (api: ${apiUp}, pg: ${pgUp}, elapsed: ${elapsed}s)"
                        }
                        if (!ready) {
                            echo "ERROR: Stack not ready after 60s (10 checks failed)"
                            sh "DOCKER_HOST=\$DOCKER_HOST docker compose -f \${DOCKER_COMPOSE_FILE} logs --tail=100 || true"
                            sh "DOCKER_HOST=\$DOCKER_HOST docker compose -f \${DOCKER_COMPOSE_FILE} ps || true"
                            error("Integration stack failed to start within 60 seconds")
                        }
                        echo "Infra ready after ${elapsed}s (${checks} checks)"

                        // Start test container (no auto-run command, tests run via exec)
                        sh "DOCKER_HOST=\$DOCKER_HOST docker compose -f \${DOCKER_COMPOSE_FILE} -f docker-compose.test.yml up -d test"

                        // FR5 guard: confirm docker compose run applies the test service's
                        // 1 CPU / 512 MB limits to one-off shard containers.
                        sh '''
                            set +x
                            PROBE_ID=$(DOCKER_HOST=$DOCKER_HOST docker compose -f ${DOCKER_COMPOSE_FILE} -f docker-compose.test.yml run -d --rm -T test sleep 30 2>/dev/null | tail -1)
                            LIMITS=$(DOCKER_HOST=$DOCKER_HOST docker inspect --format 'NanoCpus={{.HostConfig.NanoCpus}} Memory={{.HostConfig.Memory}}' "$PROBE_ID")
                            DOCKER_HOST=$DOCKER_HOST docker rm -f "$PROBE_ID" >/dev/null
                            echo "Shard container limits: $LIMITS"
                            echo "$LIMITS" | grep -qx 'NanoCpus=1000000000 Memory=536870912'
                        '''

                        // Shard the Jest integration suite across N isolated databases.
                        // Empty defaults to 4; 2 is the fallback for the 10-way pilot.
                        def integrationShards = (params.INTEGRATION_SHARDS ?: '4').trim()
                        if (!(integrationShards in ['1', '2', '4'])) {
                            error("INTEGRATION_SHARDS must be 1, 2 or 4 (empty defaults to 4), got '${integrationShards}'")
                        }
                        def shardCount = integrationShards.toInteger()

                        // Create one database per shard. Keep this idempotent so a
                        // retried build can reuse an existing shard DB.
                        for (int i = 1; i <= shardCount; i++) {
                            sh """
                                DOCKER_HOST=\$DOCKER_HOST docker compose -f \${DOCKER_COMPOSE_FILE} -f docker-compose.test.yml \
                                  exec -T postgres psql -U postgres -d postgres -tAc \
                                  "SELECT 1 FROM pg_database WHERE datname='vibecode_shard_${i}'" \
                                  | grep -q 1 \
                                  || DOCKER_HOST=\$DOCKER_HOST docker compose -f \${DOCKER_COMPOSE_FILE} -f docker-compose.test.yml \
                                       exec -T postgres createdb -U postgres vibecode_shard_${i}
                            """
                        }

                        // Helper unit tests need no shard DB; run them once. The
                        // sharding parse test also runs here because the test
                        // container has jq (the Jenkins agent does not).
                        sh "DOCKER_HOST=\$DOCKER_HOST docker compose -f \${DOCKER_COMPOSE_FILE} -f docker-compose.test.yml exec -T test bash integration-test/helpers_unit.test.sh"
                        sh "DOCKER_HOST=\$DOCKER_HOST docker compose -f \${DOCKER_COMPOSE_FILE} -f docker-compose.test.yml exec -T -e DATABASE_URL=vibecode_shard_test test bash integration-test/run_sharding.test.sh"

                        // One one-off test container per shard. docker compose run
                        // applies the test service's 1 CPU / 512 MB limits.
                        def shardBranches = [:]
                        for (int i = 1; i <= shardCount; i++) {
                            def idx = i
                            shardBranches["shard-${idx}"] = {
                                echo "Integration shard ${idx}/${shardCount} (vibecode_shard_${idx})"
                                sh """
                                    set +x
                                    DOCKER_HOST=\$DOCKER_HOST docker compose -f \${DOCKER_COMPOSE_FILE} -f docker-compose.test.yml \
                                      run --rm -T \
                                      -e DATABASE_URL=postgresql://postgres:${POSTGRES_PASSWORD}@postgres:5432/vibecode_shard_${idx} \
                                      test bash integration-test/run.sh --jest-shard ${idx}/${shardCount}
                                """
                            }
                        }
                        parallel shardBranches

                        // The curl suites run once against the long-lived API/test container.
                        sh """
                            DOCKER_HOST=\$DOCKER_HOST docker compose -f \${DOCKER_COMPOSE_FILE} -f docker-compose.test.yml \
                              exec -T test bash integration-test/run.sh --curl-only
                        """
                    }
                }
            }
        }

        stage('Fleet Clean Cut') {
            when { expression { env.DOCS_ONLY != 'true' } }
            steps {
                sh '''
                    set -euo pipefail
                    DB=vibecode_fg54_cut
                    PASS="${POSTGRES_PASSWORD:-changeme}"
                    COMPOSE="docker compose -f ${DOCKER_COMPOSE_FILE} -f docker-compose.test.yml"
                    export DOCKER_HOST="${DOCKER_HOST:-}"

                    # 057 is now part of the default chain and drops the
                    # legacy tables, so this stage verifies it on a fresh
                    # database.
                    $COMPOSE exec -T postgres psql -U postgres -d postgres \
                        -c "DROP DATABASE IF EXISTS $DB WITH (FORCE)" \
                        -c "CREATE DATABASE $DB"

                    # Apply the default chain and require the manager/lease
                    # integration suite; a missing fleet schema fails rather
                    # than skips.
                    $COMPOSE exec -T test bash -lc \
                        "cd /app && DATABASE_URL=postgresql://postgres:${PASS}@postgres:5432/$DB bash integration-test/fleet-clean-cut.sh"
                '''
            }
        }

        stage('CI Smoke Failure') {
            when {
                expression { env.DOCS_ONLY != 'true' && params.CI_SMOKE_FAIL }
            }
            steps {
                error('CI_SMOKE_FAIL requested; exercising the failure cleanup path.')
            }
        }

        stage('Registry Release Package') {
            when { expression { env.DOCS_ONLY != 'true' && params.REGISTRY_RELEASE } }
            steps {
                nodejs('Node') {
                    script {
                        // Registry host, namespace and credential ID are fixed,
                        // trusted values. Only the release tag may be chosen by
                        // the build caller, with a strict allowlist pattern.
                        def registryUrl = '192.168.3.51:3300'
                        def namespace = 'gitadmin'
                        def releaseTag = params.RELEASE_TAG?.trim() ?: ''
                        if (releaseTag && !(releaseTag ==~ /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/)) {
                            error("Invalid RELEASE_TAG '${releaseTag}': use 1-64 characters from [A-Za-z0-9._-], starting with alphanumeric")
                        }
                        withCredentials([usernamePassword(
                            credentialsId: 'gitea-registry',
                            usernameVariable: 'REGISTRY_USER',
                            passwordVariable: 'REGISTRY_PASSWORD'
                        )]) {
                            withEnv([
                                "REGISTRY_URL=${registryUrl}",
                                "REGISTRY_NAMESPACE=${namespace}",
                                "RELEASE_TAG=${releaseTag}"
                            ]) {
                                sh '''#!/bin/sh
                                    set -eu
                                    cfg="$(mktemp -d)"
                                    trap 'rm -rf "$cfg"' EXIT
                                    export DOCKER_CONFIG="$cfg"
                                    printf '%s' "$REGISTRY_PASSWORD" | docker login "$REGISTRY_URL" -u "$REGISTRY_USER" --password-stdin
                                    . agent/scripts/sandbox-ci-env.sh
                                    set -- --registry "$REGISTRY_URL" --namespace "$REGISTRY_NAMESPACE"
                                    if [ -n "${RELEASE_TAG:-}" ]; then
                                      set -- "$@" --tag "$RELEASE_TAG"
                                    fi
                                    bash scripts/publish-release.sh "$@"
                                '''
                            }
                        }
                        archiveArtifacts artifacts: 'dist/release/*.zip', fingerprint: true, allowEmptyArchive: false
                    }
                }
            }
        }
    }

    post {
        always {
            script {
                try {
                    if (env.CI_DOCKER_HOST && env.CI_DOCKER_DAEMON_ID) {
                        sh """
                            CI_DOCKER_HOST='${env.CI_DOCKER_HOST}' \
                            CI_DOCKER_DAEMON_ID='${env.CI_DOCKER_DAEMON_ID}' \
                            bash agent/scripts/jenkins-docker-cleanup.sh \
                                --compose-project '${COMPOSE_PROJECT_NAME}' \
                                --build-id '${BUILD_NUMBER}' \
                                --job "\$VIBECODE_CI_JOB"
                            CI_DOCKER_HOST='${env.CI_DOCKER_HOST}' \
                            CI_DOCKER_DAEMON_ID='${env.CI_DOCKER_DAEMON_ID}' \
                            bash agent/scripts/jenkins-docker-cleanup.sh \
                                --build-images '${BUILD_NUMBER}' \
                                --job "\$VIBECODE_CI_JOB"
                        """
                    } else {
                        echo 'No captured CI daemon; skipping post-build Docker cleanup.'
                    }
                } catch (Exception e) {
                    echo "Cleanup failed (non-fatal): ${e.getMessage()}"
                }
            }
        }
        cleanup {
            cleanWs()
        }
        failure {
            echo 'Pipeline failed. Check logs for details.'
        }
    }
}
