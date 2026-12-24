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
