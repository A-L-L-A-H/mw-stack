FROM node:24-alpine
ENV NODE_ENV=production
WORKDIR /app
COPY package.json ./
RUN npm install --omit=dev --no-audit --no-fund
COPY src ./src
COPY catalog.json ./catalog.json
USER node
EXPOSE 4400
CMD ["npm", "start"]
