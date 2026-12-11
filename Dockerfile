FROM node:20-alpine

WORKDIR /app

# Install fonts for Vietnamese rendering in @napi-rs/canvas
RUN apk add --no-cache fontconfig ttf-dejavu

COPY package*.json ./
RUN npm ci --omit=dev

COPY . .

EXPOSE 3000

CMD ["npm", "start"]
