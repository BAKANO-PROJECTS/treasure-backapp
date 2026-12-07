import { NextFunction, Request, Response } from "express";
import { Types } from "mongoose";
import bcrypt from "bcryptjs";
import { AppSetting } from "../models/appSetting.model";
import { CommissionPayment } from "../models/commissionPayment.model";
import { commissionSummary } from "../services/commission.service";
import { badRequest, conflict, forbidden, notFound } from "../errors/httpError";
import { commercialDateKey, parseRangeEdge } from "../utils/dates";
import { round2 } from "../utils/units";

/**
 * Comisiones del bartender (solo Gerencia): lo generado por crucero, lo
 * pagado y lo pendiente. Ver services/commission.service.ts.
 */
export async function listCommissions(_req: Request, res: Response, next: NextFunction) {
  try {
    res.json(await commissionSummary());
  } catch (err) {
    next(err);
  }
}

/**
 * Lo que ve el bartender de su comisión (pedido de Gerencia, 4-dic-2026: "el
 * barman quiere ver su venta del crucero para saber sobre su 10 %"). Solo
 * lectura: el crucero en curso y sus últimos cruceros.
 */
export async function myCommissions(req: Request, res: Response, next: NextFunction) {
  try {
    // Gerencia da la clave cuando quiere que la vean (pedido de Gerencia, 7-dic-2026).
    const setting = await AppSetting.findOne({ key: "commissionKey" }).lean();
    const hash = setting?.value?.hash as string | undefined;
    if (!hash) throw forbidden("Gerencia todavía no ha dado la clave para ver el 10 %");
    if (!(await bcrypt.compare(String(req.body?.key ?? ""), hash))) throw forbidden("Clave incorrecta");
    const { cruises, rate } = await commissionSummary();
    const mine = cruises
      .filter((c) => c.state === "en_curso" || c.bartenderId === req.auth!.sub)
      .slice(0, 6)
      .map((c) => ({
        id: c.id,
        code: c.code,
        routeFrom: c.routeFrom,
        routeTo: c.routeTo,
        startDate: c.startDate,
        endDate: c.endDate,
        bartenderName: c.bartenderName,
        salesAll: c.salesAll,
        sales: c.sales,
        divisor: c.divisor,
        commission: c.state === "en_curso" ? c.projected : c.commission,
        paid: c.paid,
        pending: c.pending,
        state: c.state,
      }));
    res.json({ rate, cruises: mine });
  } catch (err) {
    next(err);
  }
}

/** Gerencia pone o cambia la clave con la que el bartender ve su 10 %. */
export async function setCommissionKey(req: Request, res: Response, next: NextFunction) {
  try {
    const key = String(req.body?.key ?? "").trim();
    if (key.length < 4) throw badRequest("La clave debe tener al menos 4 caracteres");
    await AppSetting.updateOne(
      { key: "commissionKey" },
      { $set: { value: { hash: await bcrypt.hash(key, 10) }, updatedByName: req.auth!.name } },
      { upsert: true },
    );
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
}

/** Registra el pago de los cruceros elegidos de un bartender. */
export async function createCommissionPayment(req: Request, res: Response, next: NextFunction) {
  try {
    const { cruiseIds, paidAt, note, method, reference } = req.body as {
      cruiseIds?: unknown;
      paidAt?: string;
      note?: string;
      method?: string;
      reference?: string;
    };
    if (method !== undefined && method !== "transferencia" && method !== "efectivo") {
      throw badRequest("Elige transferencia o efectivo");
    }
    const ids = Array.isArray(cruiseIds) ? [...new Set(cruiseIds.map(String))] : [];
    if (!ids.length) throw badRequest("Elige los cruceros que pagas");

    const today = commercialDateKey();
    const day = paidAt || today;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) throw badRequest("Fecha de pago inválida");
    if (day > today) throw badRequest("La fecha de pago no puede ser futura");

    // Cada crucero elegido se paga completo (lo pendiente) y el pago guarda el detalle (prefactura).
    const summary = await commissionSummary();
    const picked = [];
    for (const id of ids) {
      const row = summary.cruises.find((c) => c.id === id);
      if (row?.state === "en_curso") throw conflict(`El crucero ${row.code || row.name} sigue en curso: su comisión es proyectada`);
      if (row?.state === "retenida") throw conflict(`Asigna la persona que atendió el crucero ${row.code || row.name} antes de pagar`);
      if (!row || row.pending <= 0) {
        throw conflict(`${row ? `El crucero ${row.code || row.name}` : "Un crucero elegido"} ya no tiene comisión pendiente. Recarga la página.`);
      }
      if (!row.bartenderId) throw badRequest(`Asigna el bartender del crucero ${row.code || row.name} antes de pagar`);
      picked.push(row);
    }
    if (new Set(picked.map((r) => r.bartenderId)).size > 1) {
      throw badRequest("Un pago es de un solo bartender: elige cruceros del mismo");
    }

    const payment = await CommissionPayment.create({
      amount: round2(picked.reduce((s, r) => s + r.pending, 0)),
      bartender: new Types.ObjectId(picked[0]!.bartenderId!),
      bartenderName: picked[0]!.bartenderName,
      items: picked.map((r) => ({ cruise: new Types.ObjectId(r.id), code: r.code || r.name, sales: r.sales, amount: r.pending })),
      // Mediodía en Galápagos: la fecha no cambia de día por la zona horaria.
      paidAt: new Date(parseRangeEdge(day, "start")!.getTime() + 12 * 3600_000),
      method: method ?? "",
      reference: String(reference ?? "").trim().slice(0, 80),
      note: String(note ?? "").trim().slice(0, 300),
      by: new Types.ObjectId(req.auth!.sub),
      byName: req.auth!.name,
    });
    res.status(201).json({ ...(await commissionSummary()), paymentId: payment._id.toString() });
  } catch (err) {
    next(err);
  }
}

/** Un pago mal registrado no se borra: se anula con motivo y deja de descontar. */
export async function voidCommissionPayment(req: Request, res: Response, next: NextFunction) {
  try {
    const id = String(req.params.id);
    const reason = String((req.body as { reason?: string })?.reason ?? "").trim();
    if (!Types.ObjectId.isValid(id)) throw notFound("Pago no encontrado");
    if (!reason) throw badRequest("Escribe el motivo de la anulación");

    const payment = await CommissionPayment.findById(id);
    if (!payment) throw notFound("Pago no encontrado");
    if (payment.status === "anulado") throw conflict("Ese pago ya está anulado");

    payment.status = "anulado";
    payment.voided = {
      by: new Types.ObjectId(req.auth!.sub),
      byName: req.auth!.name,
      at: new Date(),
      reason: reason.slice(0, 300),
    };
    await payment.save();
    res.json(await commissionSummary());
  } catch (err) {
    next(err);
  }
}
