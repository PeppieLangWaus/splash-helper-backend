import mongoose, { Document, Schema } from 'mongoose';

export interface IGuideLoadout extends Document {
  /** Identifies which guide page shows this loadout, e.g. `normal-knight`. */
  guideKey: string;
  /** Slug of the GearLoadout the guide displays; edits to that loadout show up in the guide. */
  slug: string;
  createdAt: Date;
  updatedAt: Date;
}

const GuideLoadoutSchema = new Schema<IGuideLoadout>(
  {
    guideKey: { type: String, required: true, unique: true },
    slug: { type: String, required: true },
  },
  { timestamps: true },
);

export const GuideLoadout = mongoose.model<IGuideLoadout>('GuideLoadout', GuideLoadoutSchema);
