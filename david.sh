#!/bin/bash
IMAGE="ghcr.io/tbdavid2019/telegram-channel-web:latest"

echo "Pulling latest image: $IMAGE..."

docker pull $IMAGE || true

echo "Stopping existing containers..."
docker rm -f telegram-channel-web-1 telegram-channel-web-2 telegram-channel-web-3 watchtower-telegram-channel-web 2>/dev/null || true

echo "Starting telegram-channel-web-1 on port 3333..."
docker run -d --name telegram-channel-web-1 --restart unless-stopped \
  --label com.centurylinklabs.watchtower.scope=telegram-channel-web \
  --label com.centurylinklabs.watchtower.enable=true \
  -p 3333:4321 --env-file .env -v telegram-channel-web-data1:/app/data \
  $IMAGE

echo "Starting telegram-channel-web-2 on port 3334..."
docker run -d --name telegram-channel-web-2 --restart unless-stopped \
  --label com.centurylinklabs.watchtower.scope=telegram-channel-web \
  --label com.centurylinklabs.watchtower.enable=true \
  -p 3334:4321 --env-file .env2 -v telegram-channel-web-data2:/app/data \
  $IMAGE

echo "Starting telegram-channel-web-3 on port 3335..."
docker run -d --name telegram-channel-web-3 --restart unless-stopped \
  --label com.centurylinklabs.watchtower.scope=telegram-channel-web \
  --label com.centurylinklabs.watchtower.enable=true \
  -p 3335:4321 --env-file .env3 -v telegram-channel-web-data3:/app/data \
  $IMAGE

echo "Starting Watchtower for auto CI/CD updates..."
docker run -d --name watchtower-telegram-channel-web --restart unless-stopped \
  -v /var/run/docker.sock:/var/run/docker.sock \
  -e DOCKER_API_VERSION=1.44 \
  -e WATCHTOWER_CLEANUP=true \
  -e WATCHTOWER_POLL_INTERVAL=300 \
  -e WATCHTOWER_SCOPE=telegram-channel-web \
  containrrr/watchtower:latest \
  telegram-channel-web-1 telegram-channel-web-2 telegram-channel-web-3

echo "All services deployed successfully!"