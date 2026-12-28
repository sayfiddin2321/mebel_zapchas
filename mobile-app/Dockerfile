FROM node:22-alpine AS builder
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
ARG VITE_API_URL=https://api.mebelpos.uz/api/v1
# Veb-panel doim eng yangi versiya, "yangilang" xabari kerak emas
ENV VITE_API_URL=$VITE_API_URL VITE_APP_VERSION_CODE=999999 VITE_APP_VERSION_NAME=web
RUN npm run build

FROM nginx:1.27-alpine
COPY nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=builder /app/dist /usr/share/nginx/html
