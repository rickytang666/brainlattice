# lint, format and types for everything: fast enough to run after every edit
.PHONY: check check-backend check-frontend check-cli
check:
	@$(MAKE) --no-print-directory -k -j3 check-backend check-frontend check-cli

check-backend:
	cd backend && uv run ruff check .
	cd backend && uv run ruff format --check .

check-frontend: frontend/node_modules
	cd frontend && pnpm lint
	cd frontend && pnpm format:check
	cd frontend && pnpm exec tsc -b

check-cli: cli/node_modules
	cd cli && npm run lint
	cd cli && npm run format:check
	cd cli && npm run typecheck

.PHONY: test test-backend test-cli
test:
	@$(MAKE) --no-print-directory -k -j2 test-backend test-cli

# backend/.env can hold a real database, so the tests always get an address that can't connect
test-backend:
	cd backend && DATABASE_URL=postgresql://nobody:x@127.0.0.1:1/none scripts/with_postgres.sh uv run python -m pytest tests -q

test-cli: cli/node_modules
	cd cli && npm test

.PHONY: build build-frontend build-cli
build:
	@$(MAKE) --no-print-directory -k -j2 build-frontend build-cli

build-frontend: frontend/node_modules
	cd frontend && pnpm build

build-cli: cli/node_modules
	cd cli && npm run build

# run before a push; CI adds React Doctor
.PHONY: ci
ci: check test build

.PHONY: fix
fix: frontend/node_modules cli/node_modules
	cd backend && uv run ruff check --fix --exit-zero . && uv run ruff format .
	cd frontend && pnpm exec biome check --write --assist-enabled=false
	cd cli && npx biome check --write --assist-enabled=false

# installs what the lockfiles pin and turns on the commit hook
.PHONY: setup setup-backend setup-frontend setup-cli
setup: setup-backend setup-frontend setup-cli
	git config core.hooksPath .githooks

setup-backend:
	cd backend && uv sync --frozen

setup-frontend:
	cd frontend && pnpm install --frozen-lockfile

setup-cli:
	cd cli && npm ci

# the app on this computer, with nothing from the .env files and no live service
.PHONY: dev dev-cli
dev:
	@scripts/dev.sh

# like: make dev-cli ARGS="delete 'Sample calculus' --yes"
dev-cli: cli/node_modules
	@scripts/dev.sh cli $(ARGS)

# separate from check because npx may have to download it
.PHONY: doctor
doctor:
	cd frontend && npx --yes react-doctor@latest . --verbose --scope full --no-score --blocking error

frontend/node_modules cli/node_modules:
	@echo "$@ is missing, run: make setup"; exit 1
