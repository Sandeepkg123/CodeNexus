// Shared MongoDB connector.
// mongoose is installed ONLY in backend/package.json. Never add it to a
// service's package.json: a second copy of mongoose would register models on
// an instance that never connects, and every query would hang.
import mongoose from "mongoose";

export async function connectDB(uri = process.env.MONGODB_URI) {
  if (!uri) {
    throw new Error("MONGODB_URI is not set (see the service's .env.example)");
  }
  mongoose.set("strictQuery", true);
  await mongoose.connect(uri, { maxPoolSize: 10 });
  const { host, name } = mongoose.connection;
  console.log(`[mongo] connected to ${host}/${name}`);
  return mongoose.connection;
}

export { mongoose };
