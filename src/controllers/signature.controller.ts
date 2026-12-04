import { NextFunction, Request, Response } from "express";
import { Types } from "mongoose";
import { chargeableQty, Order } from "../models/order.model";
import { Signature } from "../models/signature.model";
import { accountScope } from "../services/account.service";
import { badRequest, notFound } from "../errors/httpError";
import { round2 } from "../utils/units";

/** Tope de la imagen de la firma: un trazo a mano en PNG pesa decenas de KB. */
const MAX_IMAGE = 400_000;

function cabinOf(req: Request) {
  const { cruiseId, cabinNumber } = req.params;
  if (!Types.ObjectId.isValid(String(cruiseId))) throw notFound("Crucero no encontrado");
  const cabin = Number(cabinNumber);
  if (!Number.isInteger(cabin) || cabin < 1) throw badRequest("Cabina inválida");
  return { cruiseId: String(cruiseId), cabin };
}

/** Consumos de la cabina que aún no firmó el pasajero (lo de la última firma en adelante). */
async function unsigned(cruiseId: string, cabin: number) {
  const [scope, signatures] = await Promise.all([
    accountScope(cruiseId, cabin),
    Signature.find({ cruise: cruiseId, cabinNumber: cabin }).sort({ createdAt: -1 }).lean(),
  ]);
  const signed = new Set(signatures.flatMap((s) => s.items.map((i) => i.order.toString())));
  const orders = await Order.find({ $or: scope, status: { $in: ["entregada", "pendiente"] }, undo: null })
    .select("items clientAt createdAt")
    .sort({ createdAt: 1 })
    .lean();
  const items = orders
    .filter((o) => !signed.has(o._id.toString()))
    .flatMap((o) =>
      o.items
        .map((i) => ({ order: o._id, name: i.name, qty: chargeableQty(i), courtesy: Boolean(i.courtesy), unitPrice: i.unitPrice, at: o.clientAt ?? o.createdAt! }))
        .filter((i) => i.qty > 0)
        .map(({ unitPrice, ...i }) => ({ ...i, total: i.courtesy ? 0 : round2(i.qty * unitPrice) })),
    );
  return { items, signatures };
}

export async function cabinSignatures(req: Request, res: Response, next: NextFunction) {
  try {
    const { cruiseId, cabin } = cabinOf(req);
    const { items, signatures } = await unsigned(cruiseId, cabin);
    res.json({
      pending: { items, total: round2(items.reduce((s, i) => s + i.total, 0)) },
      signatures: signatures.map((s) => ({
        id: s._id.toString(),
        signerName: s.signerName,
        items: s.items,
        total: s.total,
        image: s.image,
        byName: s.byName,
        signedAt: s.createdAt,
      })),
    });
  } catch (err) {
    next(err);
  }
}

/** El pasajero firma la lista que vio: solo se guardan esos consumos (los que entraron después quedan para la próxima). */
export async function signCabin(req: Request, res: Response, next: NextFunction) {
  try {
    const { cruiseId, cabin } = cabinOf(req);
    const { signerName, image, orderIds } = req.body as { signerName?: unknown; image?: unknown; orderIds?: unknown };
    const name = typeof signerName === "string" ? signerName.trim() : "";
    if (!name) throw badRequest("Escribe el nombre de quien firma");
    if (typeof image !== "string" || !image.startsWith("data:image/png;base64,") || image.length > MAX_IMAGE) {
      throw badRequest("Falta la firma");
    }
    const seen = new Set(Array.isArray(orderIds) ? orderIds.map(String) : []);
    const items = (await unsigned(cruiseId, cabin)).items.filter((i) => seen.has(i.order.toString()));
    if (!items.length) throw badRequest("No hay consumos nuevos por firmar");
    const signature = await Signature.create({
      cruise: cruiseId,
      cabinNumber: cabin,
      items,
      total: round2(items.reduce((s, i) => s + i.total, 0)),
      signerName: name,
      image,
      by: req.auth!.sub,
      byName: req.auth!.name,
    });
    res.status(201).json({ id: signature._id.toString() });
  } catch (err) {
    next(err);
  }
}
