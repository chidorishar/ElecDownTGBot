FROM node:20-alpine

# Install DejaVu fonts so sharp/librsvg renders Cyrillic text cleanly on Alpine (ARM64 & x86_64)
RUN apk add --no-cache font-dejavu

WORKDIR /app

COPY package*.json ./
RUN npm install --omit=dev

COPY . .

RUN mkdir -p /app/data

ENV NODE_ENV=production
ENV TZ=Europe/Kyiv

CMD ["npm", "start"]
