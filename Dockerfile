# Use official Node 20 image
FROM node:20

# Set working directory
WORKDIR /app

# Copy package.json and package-lock.json first
COPY package*.json ./

# Install dependencies
RUN npm install

# Copy the rest of the code
COPY . .

# Compile TypeScript
RUN npm run build

# Expose port
EXPOSE 3000

# Start the server when container runs
CMD ["npx", "tsx", "src/index.ts"]