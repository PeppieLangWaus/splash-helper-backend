import mongoose, { Document, Schema } from 'mongoose';

export interface ISimulatorScene extends Document {
  /** Public share id, in the URL as `?scene=<slug>`. */
  slug: string;
  /** The simulator's own base64url scene encoding. The server never interprets it: the frontend
   *  decodes and validates it, so a malformed scene simply fails to open. */
  scene: string;
  createdAt: Date;
}

const SimulatorSceneSchema = new Schema<ISimulatorScene>(
  {
    slug: { type: String, required: true, unique: true },
    scene: { type: String, required: true },
  },
  { timestamps: { createdAt: true, updatedAt: false } },
);

export const SimulatorScene = mongoose.model<ISimulatorScene>('SimulatorScene', SimulatorSceneSchema);
