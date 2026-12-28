FROM node:20-alpine

WORKDIR /app

COPY server/package*.json ./
RUN npm install --omit=dev

COPY server/ ./

#Folder for compressed written prescription pad photos

RUN mkdir -p /app/uploads

EXPOSE 4000
CMD ["node", "index.js"]