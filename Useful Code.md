## Restart Docker -HTTP 500 error

check status = http://localhost:3333/api/v1/health

Restart = systemctl --user restart docker-desktop

## Dev Setup

npm install
docker compose -f docker/docker-compose.dev.yml up -d
npm run database:setup

npm run start:server
npm run start:client

Open https://localhost:4200/en in your browser

## Dev Server - "JavaScript heap out of memory"

Node stops at about 2 GB of heap by default.

free -h - check there is enough free RAM first (Docker Desktop and browser tabs use a lot)
Press Ctrl+C in the old start:server terminal - a crashed API can leave the terminal looking like it is still running
curl http://localhost:3334/api/v1/health - check the dev API is running (3333 is the production container)

If it crashes again, restart with a 4 GB limit:

NODE_OPTIONS=--max-old-space-size=4096 npm run start:server

Note what you were doing (import, data gathering, saving code) and keep the log lines above "Last few GCs".

## Failed Automatic Github upstream merge

git status - ensure everying is clean and commited
git checkout main - ensure working from main branch
git merge upstream/main - pulls in upstream commits and shows merge conflicts

## Failed Git Commit ghostfolio@3.100.0 affected:lint error

npx nx affected:lint --fix
npm run format:write

npx nx affected:lint -- if top line doesnt work

## Build production Image

docker compose -f docker/docker-compose.build.yml build
docker tag ghostfolio/ghostfolio:local ghostfolio-ghostfolio
docker compose -f docker/docker-compose.yml up -d --no-deps --no-build ghostfolio
