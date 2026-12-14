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

On Bash, use `LABELWEB_DEVICE=gpu docker compose up --build`. Set `LABELWEB_DEVICE=cpu` to start in CPU mode again. If the container starts and CUDA fails its startup check, the AI service uses CPU. The internal `/health` endpoint reports the selected devices in `gpu.torch_device` and `medsam.device`.

After the containers start, open:

| Service                 | URL                          |
| ----------------------- | ---------------------------- |
| Web application         | http://localhost             |
| Backend API             | http://localhost:5000/api    |
| AI service health check | http://localhost:5001/health |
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

## Project Structure

```text
label_web/
├── docs/                   # Specialized feature and workflow documentation
│   ├── CLASSIFICATION_EXPORT.md
│   ├── SEGMENTATION.md
│   └── WORKFLOW.md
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
└── docker-compose.yml      # Local multi-service environment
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
* **AI prediction is unavailable:** Load the model from Model Management and check http://localhost:5001/health.
* **Frontend changes do not appear:** Rebuild it with `docker compose up -d --build frontend`.

## Acknowledgements

This project was built for AI and Computer Vision dataset preparation and annotation workflows at SigM Lab.
