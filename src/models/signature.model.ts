import mongoose, { Schema, Types } from "mongoose";

/**
 * Firma del pasajero sobre lo que consumió (pedido de Gerencia, 4-dic-2026:
 * dos pasajeros negaron consumos y el bar se defendía con un cuaderno). Cada
 * firma cubre lo registrado desde la firma anterior y guarda la lista tal como
 * la vio el pasajero, aunque después se corrija la cuenta.
 */
export interface ISignatureItem {
  order: Types.ObjectId;
  name: string;
  qty: number;
  total: number;
  courtesy: boolean;
  at: Date;
}

export interface ISignature {
  cruise: Types.ObjectId;
  cabinNumber: number;
  items: ISignatureItem[];
  total: number;
  signerName: string;
  /** PNG en data URL, dibujado con el dedo en la tableta. */
  image: string;
  by: Types.ObjectId;
  byName: string;
  createdAt?: Date;
}

const itemSchema = new Schema<ISignatureItem>(
  {
    order: { type: Schema.Types.ObjectId, ref: "Order", required: true },
    name: { type: String, required: true },
    qty: { type: Number, required: true },
    total: { type: Number, required: true },
    courtesy: { type: Boolean, default: false },
    at: { type: Date, required: true },
  },
  { _id: false },
);

const signatureSchema = new Schema<ISignature>(
  {
    cruise: { type: Schema.Types.ObjectId, ref: "Cruise", required: true },
    cabinNumber: { type: Number, required: true },
    items: { type: [itemSchema], default: [] },
    total: { type: Number, required: true },
    signerName: { type: String, required: true, trim: true },
    image: { type: String, required: true },
    by: { type: Schema.Types.ObjectId, ref: "User", required: true },
    byName: { type: String, default: "" },
  },
  { timestamps: true },
);

signatureSchema.index({ cruise: 1, cabinNumber: 1, createdAt: -1 });

export const Signature = mongoose.model<ISignature>("Signature", signatureSchema);
