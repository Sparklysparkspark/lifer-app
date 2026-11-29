// The self-hosting page's install steps. Each must also appear in docs/docs/install/docker.md
// (selfHosting.test.ts checks), so the page and the guide never disagree.
export const composeFile = `services:
  postgres:
    image: postgres:18-alpine
    restart: unless-stopped
    # Time to finish writing on shutdown, and enough shared memory for large queries.
    stop_grace_period: 1m
    shm_size: 256mb
    environment:
      POSTGRES_USER: lifer
      POSTGRES_DB: lifer
      # Only for the first start: Lifer then moves the database onto a generated password.
      POSTGRES_PASSWORD: lifer
    volumes:
      - lifer-db:/var/lib/postgresql
    healthcheck:
      test: ["CMD-SHELL", "pg_isready -h 127.0.0.1 -U lifer -d lifer"]
      interval: 2s
      timeout: 3s
      retries: 30

  # Runs for a moment at each start, so Lifer can write to your photos folder.
  permissions:
    image: ghcr.io/sparklysparkspark/lifer-app:release
    user: "0:0"
    network_mode: none
    restart: "no"
    entrypoint: ["/usr/local/bin/lifer-fix-permissions"]
    command: ["/data", "/app-data"]
    volumes:
      - <your-photos-folder>:/data
      - lifer-app-data:/app-data

  api:
    # "release" is the newest stable version. Use a version number, like 0.12.0, to update
    # only when you choose.
    image: ghcr.io/sparklysparkspark/lifer-app:release
    restart: unless-stopped
    init: true
    user: "568:568"
    depends_on:
      postgres:
        condition: service_healthy
      permissions:
        condition: service_completed_successfully
    environment:
      DATABASE_URL: postgres://lifer:lifer@postgres:5432/lifer
      NODE_ENV: production
      PORT: 4000
      DATA_DIR: /data
      APP_DATA_DIR: /app-data
    ports:
      - "4000:4000"
    volumes:
      # Your wildlife photos.
      - <your-photos-folder>:/data
      # Lifer's own files: previews, the offline map, models, downloads.
      - lifer-app-data:/app-data

volumes:
  lifer-db:
  lifer-app-data:
`;
export const upCommand = "docker compose up -d";
