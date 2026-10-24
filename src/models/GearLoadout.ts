import mongoose, { Document, Schema, Types } from 'mongoose';

export interface IGearLoadoutSlots {
  head?: number;
  cape?: number;
  neck?: number;
  weapon?: number;
  body?: number;
  shield?: number;
  legs?: number;
  hands?: number;
  feet?: number;
  ring?: number;
  ammo?: number;
}

export interface IGearLoadout extends Document {
  /** Public share id, for both a logged-in user's saved loadout AND an anonymous share — a
   *  saved loadout is already shareable at the same URL, no separate "generate a link" step. */
  slug: string;
  /** Set only when created via the authenticated save endpoint; absent for anonymous shares. */
  userId?: Types.ObjectId;
  /** Denormalized, same convention as ArchivedSession.username. */
  username?: string;
  name?: string;
  slots: IGearLoadoutSlots;
  /** Fixed-length list of inventory slots, `null` for an empty one. Absent on loadouts saved
   *  before inventories were stored. */
  inventory?: (number | null)[];
  /** Parallel to `inventory`: the stack size in each slot (1 for empty and non-stackable slots).
   *  Absent on loadouts saved before quantities were stored, which read as 1 everywhere. */
  inventoryQuantities?: number[];
  createdAt: Date;
  updatedAt: Date;
}

const GearLoadoutSlotsSchema = new Schema<IGearLoadoutSlots>(
  {
    head: { type: Number },
    cape: { type: Number },
    neck: { type: Number },
    weapon: { type: Number },
    body: { type: Number },
    shield: { type: Number },
    legs: { type: Number },
    hands: { type: Number },
    feet: { type: Number },
    ring: { type: Number },
    ammo: { type: Number },
  },
  { _id: false },
);

const GearLoadoutSchema = new Schema<IGearLoadout>(
  {
    slug: { type: String, required: true, unique: true },
    userId: { type: Schema.Types.ObjectId, ref: 'User' },
    username: { type: String },
    name: { type: String, trim: true, maxlength: 100 },
    slots: { type: GearLoadoutSlotsSchema, required: true, default: {} },
    inventory: { type: [Number], default: undefined },
    inventoryQuantities: { type: [Number], default: undefined },
  },
  { timestamps: true },
);

GearLoadoutSchema.index({ userId: 1 });

export const GearLoadout = mongoose.model<IGearLoadout>('GearLoadout', GearLoadoutSchema);
