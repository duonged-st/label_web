# Label Web

A full-stack, multi-user image annotation platform for building computer vision datasets. Label Web combines project and access management, dataset partitioning, multi-label annotation, progress analytics, CSV export, and optional AI-assisted predictions in one Dockerized application.

Developed as part of AI and Computer Vision engineering work at SigM Lab.

## Tests and CI

The [CI workflow](.github/workflows/ci.yml) runs on pushes and pull requests.
It also supports manual runs from GitHub Actions. It only reads the repository
and runs tests and a frontend build. It has no deployment step or lab credentials.

Use Node.js 22 and run these commands from the repository root.

```sh
npm --prefix backend ci
npm --prefix backend test
npm --prefix frontend ci
npm --prefix frontend run lint
npm --prefix frontend test
npm --prefix frontend run build
cd frontend
npx playwright install chromium
npm run test:e2e
```

Playwright starts a local preview on port 4178 using the last frontend build.
Rebuild after changing the UI. On Windows with Edge installed, you can skip
the Chromium download and set `$env:PW_CHANNEL = 'msedge'` in PowerShell
before running `npm run test:e2e`.

The commands above use simulated storage and browser API responses. They run
without Docker or a GPU. The browser suite includes a failed save followed by
a page reload and recovery of a brush stroke from IndexedDB.

### MongoDB and MinIO integration

The separate **MongoDB and MinIO integration** job runs on GitHub-hosted Linux
runners. To run the same tests locally, start a local Docker engine configured
for Linux containers, install the backend dependencies and run this command
from the repository root.

```sh
npm --prefix backend run test:integration
```

The runner starts fresh standalone MongoDB and MinIO containers with random
credentials, loopback ports and in-memory data directories. It loads Express
routes directly, uses synthetic PNGs and never starts the application Compose
stack or reads its environment files. Teardown stops only the containers
created by that run. Docker caches the downloaded images for future runs.

The tests verify upload and deletion, concurrent votes, project permissions,
job review, annotation revisions and approved PNG/JSON exports. Some cases
deliberately interrupt a write or delete and then check the actual records
and objects. Messages prefixed with `Injected` in those cases are expected.

## Features

* Create annotation projects with custom label sets.
* Upload individual images or entire image folders.
* Split datasets by percentage or a fixed number of images per part.
* Assign projects and specific dataset parts to annotators.
* Store independent multi-label evaluations for each user and image.
* Attach AI models to projects and display ranked label suggestions.
* Track project progress, annotator productivity, and label distribution.
* Export project-level or user-level annotations as CSV.
* Manage users, projects, images, labels, and models through an admin interface.
* Store images and models in MinIO while keeping metadata in MongoDB.

## Architecture

```mermaid
flowchart TD
    U[Admin or Annotator] --> F[React frontend and Nginx]
    F -->|REST API| B[Express backend]
    B --> D[(MongoDB metadata)]
    B --> S[(MinIO object storage)]
    B --> A[Flask AI service]
    A --> S
```

| Layer      | Technologies                                                     |
| ---------- | ---------------------------------------------------------------- |
| Frontend   | React 19, Vite, Tailwind CSS, Lucide React                       |
| Backend    | Node.js 22, Express 5, Mongoose, JWT, Multer                     |
| AI service | Flask, TensorFlow/Keras, PyTorch, ONNX Runtime, Ultralytics YOLO |
| Data       | MongoDB, MinIO                                                   |
| Deployment | Docker, Docker Compose, Nginx                                    |

## Getting Started

### Prerequisites

* Docker Engine
* Docker Compose v2
* Git

### 1. Clone the repository

```bash
git clone https://github.com/duonged-st/label_web.git
cd label_web
```

### 2. Configure Docker Compose and the application

For a new installation, create both files from the repository root. If local files already exist, keep them and compare them with the examples before adding missing variables.

```bash
test -f .env || cp .env.example .env
test -f backend/.env || cp backend/.env.example backend/.env
```

Replace the placeholders before starting the services.

1. In `.env`, choose credentials for MongoDB and MinIO. For an existing installation, keep the credentials used by the running services.
2. In `backend/.env`, put the MongoDB username and password in `MONGO_URI`. Percent-encode special characters in the URI. Set `MINIO_ACCESS_KEY` and `MINIO_SECRET_KEY` to match `MINIO_ROOT_USER` and `MINIO_ROOT_PASSWORD` for the bundled MinIO service.
3. Generate separate values for `JWT_SECRET` and `AI_SERVICE_TOKEN` by running `openssl rand -hex 32` twice. Choose an initial admin password of at least 12 characters.

Docker Compose passes `backend/.env` to the backend and AI service. The frontend uses relative `/api` URLs through Nginx and needs no environment file. Keep both local files out of Git.

### 3. Start the application

```bash
docker compose up --build
```

CPU is the default. To request an NVIDIA GPU for the same AI service, set `LABELWEB_DEVICE=gpu` on a host configured for [GPU access in Docker](https://docs.docker.com/compose/how-tos/gpu-support/).

```powershell
$env:LABELWEB_DEVICE = "gpu"
docker compose up --build
```

On Bash, use `LABELWEB_DEVICE=gpu docker compose up --build`. Set `LABELWEB_DEVICE=cpu` to start in CPU mode again. If the container starts and CUDA fails its startup check, the AI service uses CPU. By default, MedSAM runs with `MEDSAM_PRECISION=mixed` (GPU: FP16 Image Encoder, FP32 Prompt Encoder & Mask Decoder; CPU automatically falls back to FP32), stores its 32-image LRU embedding cache in CPU RAM (`MEDSAM_EMBEDDING_CACHE_DEVICE=cpu`), enables the bit-exact grayscale SciPy resize fastpath (`MEDSAM_GRAYSCALE_FASTPATH=true`), and uses a decoupled CPU/GPU priority queue (`MEDSAM_PREPROCESS_CONCURRENCY=2`, `MEDSAM_QUEUE_STARVATION_LIMIT=4`, `MEDSAM_GPU_STARVATION_LIMIT=4`, strictly 1 active GPU task). You can override these in the root `.env` or shell environment (precedence: shell env > root `.env` > `backend/.env` — Compose `environment` overrides `env_file`). The internal `/health` endpoint reports the active configuration in `gpu.torch_device`, `medsam.device`, `medsam.precision`, `medsam.requested_precision`, and `medsam.cache_device`.

The AI image includes the unmodified [MedSAM ViT-B weights v1.0](https://doi.org/10.5281/zenodo.10689643) by Jun Ma and Bo Wang (2024), licensed under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). The [NOTICE](ai-service/medsam_vendor/NOTICE), [weight license](ai-service/medsam_vendor/CC-BY-4.0.txt) and [code license](ai-service/medsam_vendor/LICENSE) ship in `/app/medsam_vendor/`.

Building the AI image from source requires Zenodo access on a cache miss. The build verifies SHA-256 before packaging the checkpoint. The prebuilt image works offline with the default weights, even with an empty `medsam_models` volume and `MEDSAM_AUTO_DOWNLOAD=false`. An existing valid volume takes precedence. See [the checkpoint guide](docs/SEGMENTATION.md) for custom weights and download fallback.

Local development endpoints (`docker-compose.yml`, default ports)

| Service                 | URL                          |
| ----------------------- | ---------------------------- |
| Web application         | http://localhost             |
| Backend API             | http://localhost:5000/api    |
| AI service health check | `http://localhost/api/health` (`dependencies.aiService`; port `5001` is internal to the Docker network) |
| MinIO console           | http://localhost:9001        |
| MongoDB host port       | `localhost:27019`            |

The admin account is created automatically on the first successful database connection using `ADMIN_USERNAME` and `ADMIN_PASSWORD`.

Changing these variables later does not update an existing account.

To stop the application:

```bash
docker compose down
```

MongoDB and MinIO data remain in `mongo_data/` and `minio_data/`.

## Typical Workflow

### Administrator

1. Sign in with the configured administrator account.
2. Create a project and define its labels.
3. Upload images to the project.
4. Configure dataset parts and assign them to annotators.
5. Optionally upload an AI model, attach it to the project, and load it.
6. Monitor annotation progress and export results as CSV.

### Annotator

1. Register or sign in with a user account.
2. Open an assigned project and dataset part.
3. Select one or more labels for each image.
4. Review AI suggestions when a loaded model is attached to the project.
5. Save or reset the annotation before moving to another image.

## AI-Assisted Annotation

The AI service downloads model files from MinIO, keeps loaded models in memory, and returns ranked predictions for the current image.

Supported image-inference paths include:

* Ultralytics YOLO models: `.pt`, `.pth`
* ONNX models: `.onnx`
* TorchScript or fully serialized PyTorch models: `.pt`, `.pth`, `.bin`
* TensorFlow/Keras models: `.h5`, `.keras`

An optional JSON label map can be uploaded with a model. Both formats below are accepted:

```json
["cat", "dog", "bird"]
```

```json
{
  "0": "cat",
  "1": "dog",
  "2": "bird"
}
```

Notes:

* A raw PyTorch `state_dict` cannot be loaded without its model architecture. Export to ONNX or TorchScript instead.
* Generic ONNX and PyTorch inference assumes an image-classification input with ImageNet normalization.
* Models with custom inputs or outputs may require an adapter in `ai-service/service/inference.py` (or `ai-service/service/model_loaders.py`).
* The service keeps at most three models loaded simultaneously.
* Idle models are unloaded automatically after 30 minutes.
* Only trusted administrators should be allowed to upload serialized model files.

## Main API Routes

All protected routes require:

```http
Authorization: Bearer <token>
```

| Area                  | Representative routes                                              | Access                |
| --------------------- | ------------------------------------------------------------------ | --------------------- |
| Authentication        | `POST /api/register`, `POST /api/login`                            | Public                |
| Projects              | `GET /api/projects`, `POST /api/projects`, `PUT /api/projects/:id` | User / Admin          |
| Images                | `GET /api/images`, `POST /api/upload`, `DELETE /api/images/:id`    | User / Admin          |
| Annotations           | `POST /api/evaluate`, `DELETE /api/evaluate/:imageId`              | Assigned user / Admin |
| Users and permissions | `GET /api/users`, `PUT /api/projects/:id/access`                   | Admin                 |
| AI models             | `/api/ai-models/*`                                                 | User / Admin          |
| Statistics and export | `/api/statistics/*`, `/api/export/*`                               | Admin                 |

## Documentation

Specialized technical and workflow guides live under `docs/`:

* [Segmentation & Multi-Rater Review Guide](docs/SEGMENTATION.md) — 2D segmentation tools, raster/16-bit PNG export, multi-rater consensus review, Final Mask approval, and MedSAM setup.
* [Assignment & Review Workflow](docs/WORKFLOW.md) — roles, job assignment, review/revision cycle, overview metrics, and activity logging.
* [Classification CSV Export Format](docs/CLASSIFICATION_EXPORT.md) — column schema and aggregation rules for Classification CSV exports.
* [Operations & Incident Runbook](docs/OPERATIONS.md) — startup order, healthchecks, log rotation, safe rollback, and troubleshooting.
* [Backup & Restore Guide](docs/BACKUP_RESTORE.md) — automated MongoDB + MinIO backup schedule, encryption, retention policy, dry-run, and manual restore.
* [Security & Medical Image De-identification](docs/SECURITY_AND_PRIVACY.md) — rate limiting, security headers, upload validation, log hygiene, and medical image anonymization checklist.
* [Monitoring & Alerting Guide](docs/MONITORING.md) — optional Prometheus, Grafana, Alertmanager, cAdvisor, Node Exporter, and NVIDIA DCGM profiles.

## Project Structure

```text
label_web/
├── .github/
│   └── workflows/
│       ├── ci.yml          # Automated tests and frontend build
│       └── publish.yml     # Stage 1 CD: build and push Docker images
├── docs/                   # Specialized feature and workflow documentation
│   ├── BACKUP_RESTORE.md
│   ├── CLASSIFICATION_EXPORT.md
│   ├── MONITORING.md
│   ├── OPERATIONS.md
│   ├── SECURITY_AND_PRIVACY.md
│   ├── SEGMENTATION.md
│   └── WORKFLOW.md
├── ops/                    # Optional operations stack (backup scripts & monitoring configs)
│   ├── backup/
│   ├── monitoring/
│   └── scripts/
├── frontend/               # React UI, built and served by Nginx
│   └── src/
│       ├── components/     # Shared UI components (Navigation, AuthImage, Jobs)
│       ├── features/       # Feature-based modules
│       │   ├── images/
│       │   ├── models/
│       │   ├── projects/
│       │   └── segmentation/
│       │       ├── canvas/
│       │       ├── components/
│       │       ├── editor/
│       │       ├── review/
│       │       ├── utils/
│       │       └── workers/
│       ├── pages/          # Route-level composition pages
│       └── utils/          # Shared API client, auth image, toast, helpers
├── backend/                # Express REST API
│   ├── config/
│   ├── controllers/        # Thin HTTP route handlers
│   ├── middleware/
│   ├── models/
│   ├── scripts/
│   ├── services/           # Business logic, storage, and repositories
│   │   ├── aiModel/
│   │   ├── image/
│   │   ├── project/
│   │   └── segmentation/
│   ├── utils/              # Shared domain utilities
│   └── workers/            # Piscina mask worker pool and worker script
├── ai-service/             # Flask model loading and inference service
│   ├── app.py              # Flask entrypoint & daemon startup
│   ├── medsam_model.py
│   ├── medsam_vendor/
│   └── service/            # Runtime, model loaders, inference, cache, API
├── docker-compose.yml      # Local multi-service environment
├── docker-compose.ops.yml  # Optional backup & monitoring profiles
└── docker-compose.prod.yml # Production/prebuilt Docker Hub stack
```

## Useful Commands

```bash
# Rebuild and start in the background
docker compose up -d --build

# Follow logs from all services
docker compose logs -f

# Follow backend logs
docker compose logs -f backend

# Rebuild only the frontend
docker compose up -d --build frontend

# Check container status
docker compose ps
```

## Continuous Delivery (Docker Hub)

Stage 1 Continuous Delivery builds and publishes Docker images for `frontend`, `backend`, and `ai-service` to Docker Hub using [`.github/workflows/publish.yml`](.github/workflows/publish.yml). Server SSH access and automated lab deployment are intentionally out of scope for Stage 1.

### 1. GitHub Secrets and Docker Hub Setup

1. Sign in to [Docker Hub](https://hub.docker.com/) and create an Access Token with **Read & Write** permissions (**Account Settings → Personal access tokens**).
2. In your GitHub repository, open **Settings → Secrets and variables → Actions** and add two repository secrets:
   - `DOCKERHUB_USERNAME`: Your Docker Hub username (namespace).
   - `DOCKERHUB_TOKEN`: The Docker Hub Personal Access Token created above.
3. The workflow pushes to these three repositories under your namespace (Docker Hub creates them on first push, or you can pre-create them to configure visibility):
   - `<DOCKERHUB_USERNAME>/labelweb-frontend`
   - `<DOCKERHUB_USERNAME>/labelweb-backend`
   - `<DOCKERHUB_USERNAME>/labelweb-ai-service`

### 2. How `publish.yml` Works

- **CI Gate on `main`:** Automatic builds run via `workflow_run` only after the `CI` workflow completes with `success` on the `main` branch.
- **Manual & Release Triggers:**
  - **GitHub Release:** Publishing a GitHub Release (`release: published`) for a commit on `main` that already passed `CI` triggers `publish.yml`.
  - **Manual Run (`workflow_dispatch`):** From **Actions → Publish Docker Images → Run workflow** on `main` (or a `v*` tag on `main`), you can optionally specify:
    - `release_version`: SemVer tag such as `v1.0.0`.
    - `services`: `auto` (changed services only), `all`, `frontend`, `backend`, or `ai-service`.
- **Change Detection & Failure Recovery:** In `auto` mode, `publish.yml` compares the target commit against the last successful full (`auto`/`all`) publish run on `main`. Only changed services (excluding test-only changes under `*/tests/`, `frontend/test-results/`, and `frontend/playwright-report/`) are rebuilt. If it is the first publish, git history was reset, the previous publish failed, or `:latest` is missing on Docker Hub, all affected services are built automatically.
- **Buildx & Cache Optimization:** Images are built for `linux/amd64` with Docker Buildx and per-service GitHub Actions layer caches (`type=gha,scope=<service>`), speeding up rebuilds—especially the CUDA/PyTorch `ai-service` image.
- **Image Hygiene:** `.dockerignore` excludes `.env*`, tests, local data directories, and model checkpoints (`.pth`, `.pt`, `.onnx`, `.h5`, `.keras`, `.bin`).

### 3. Version Management and Tagging Policy

| Tag | When Applied | Mutable | Notes |
| --- | --- | --- | --- |
| `sha-<short7>` | Every published build | No | Traceable to exact Git commit SHA (first 7 characters). |
| `vX.Y.Z` (or `vX.Y.Z-rc.1`) | GitHub Release or `release_version` input | **No** | Workflow checks Docker Hub before building/promoting and aborts if the tag already exists. |
| `latest` | Non-prerelease publish on `main` HEAD | Yes | Never updated for prereleases (`-alpha`, `-rc.1`, etc.) or older commits. |

When creating a version release (e.g. `v1.0.0`) on a commit whose services were not modified since the last publish, `publish.yml` promotes the existing Docker Hub manifest with `docker buildx imagetools create` instead of rebuilding unchanged services from scratch.

### 4. Running Prebuilt Images (`docker-compose.prod.yml`)

`docker-compose.prod.yml` runs the five core services using prebuilt images. Production publishes only the frontend. Nginx forwards `/api/` to `backend:5000`. Check `http://localhost/api/health` on the default port. Direct host access to ports 5000, 27019, 9000 and 9001 remains available in development only. Check external clients before switching. Keep the same Compose project name and data paths (`./mongo_data`, `./minio_data`, `medsam_models` and read-only `./ai-service/models`).

Backup and monitoring now require an explicit `-f docker-compose.ops.yml` in addition to the production file and the desired profile. Update existing scripts and schedules using the [operations guide](docs/OPERATIONS.md).

1. Ensure `.env` and `backend/.env` exist and preserve your existing database/MinIO credentials.
2. Add Docker Hub settings to `.env` (see `.env.example`):

```dotenv
DOCKERHUB_USERNAME=your-dockerhub-username
IMAGE_TAG=latest
# Optional host port (default 80). Set CORS_ORIGINS in backend/.env to the browser origin.
# LABELWEB_HTTP_PORT=8855
# Optional for NVIDIA GPU hosts:
# LABELWEB_DEVICE=gpu
```

3. Pull and start the production stack:

```bash
docker compose -f docker-compose.prod.yml pull
docker compose -f docker-compose.prod.yml up -d
```

To pin an immutable release tag instead of `latest`, set `IMAGE_TAG=v1.0.0` in `.env` (or pass it in your shell before running `pull` and `up -d`).

### 5. Manual Rollback

- **Full-stack rollback** (e.g. back to `v1.0.0` or a commit SHA):

```bash
IMAGE_TAG=v1.0.0 docker compose -f docker-compose.prod.yml pull
IMAGE_TAG=v1.0.0 docker compose -f docker-compose.prod.yml up -d
```

  *(Or update `IMAGE_TAG=v1.0.0` in `.env` and run `docker compose -f docker-compose.prod.yml pull && docker compose -f docker-compose.prod.yml up -d`.)*

- **Single-service rollback** (e.g. revert only `frontend` to `sha-0126a6f` while keeping `IMAGE_TAG=v1.0.0` for `backend` and `ai-service`):

```bash
FRONTEND_IMAGE_TAG=sha-0126a6f docker compose -f docker-compose.prod.yml pull frontend
FRONTEND_IMAGE_TAG=sha-0126a6f docker compose -f docker-compose.prod.yml up -d frontend
```

  Supported per-service overrides: `FRONTEND_IMAGE_TAG`, `BACKEND_IMAGE_TAG`, and `AI_SERVICE_IMAGE_TAG`.

- **Verify after rollback:**

```bash
docker compose -f docker-compose.prod.yml ps
docker compose -f docker-compose.prod.yml logs --tail=50
```

## Security Notes

* Replace all default database, object-storage, administrator, and JWT credentials before deployment.
* Restrict `CORS_ORIGINS` to the actual frontend origin.
* The current `originals` MinIO bucket allows public object reads so browsers can display images.
* Review the bucket policy before exposing MinIO outside a trusted environment.
* Keep MinIO and MongoDB behind a private network in production.
* Uploaded model files should be treated as trusted code and reviewed before loading.

## Troubleshooting

* **Backend exits at startup:** Ensure `backend/.env` exists and `JWT_SECRET` contains at least 32 characters.
* If MongoDB authentication fails, check that `MONGO_URI` uses the credentials configured when the database was initialized.
* **Image or model storage fails:** Ensure the backend, AI service, and MinIO use matching access keys and bucket names.
* **AI prediction is unavailable:** Load the model from Model Management and check `http://localhost/api/health` (`dependencies.aiService`). Port `5001` of `ai-service` is internal to the Docker network and is not published to the host; to query it directly inside the container, run `docker compose exec ai-service python -c "import os, urllib.request; req = urllib.request.Request('http://127.0.0.1:5001/health', headers={'X-AI-Service-Token': os.getenv('AI_SERVICE_TOKEN', '').strip()}); print(urllib.request.urlopen(req, timeout=4).read().decode())"`.
* **Frontend changes do not appear:** Rebuild it with `docker compose up -d --build frontend`.

## Acknowledgements

This project was built for AI and Computer Vision dataset preparation and annotation workflows at SigM Lab.
