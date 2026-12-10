import os from 'os';
import mongoose from 'mongoose';

export async function connectTestDB(): Promise<void> {
  const uri = process.env.MONGODB_URI!;
  // The MongoDB driver loads `os` with a dynamic import(), which Jest's VM rejects.
  await mongoose.connect(uri, { runtimeAdapters: { os } });
}

export async function disconnectTestDB(): Promise<void> {
  await mongoose.disconnect();
}

export async function clearCollections(): Promise<void> {
  const collections = mongoose.connection.collections;
  for (const key in collections) {
    await collections[key].deleteMany({});
  }
}
