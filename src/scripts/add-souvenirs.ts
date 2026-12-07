/**
 * Alta de los souvenirs (pedido de Gerencia, 7-dic-2026; plantilla de Contífico de Paula).
 * Línea aparte: no suman a la venta del bar ni al 10 % del bartender (ver lines.service).
 * Precio = PVP sin IVA de Contífico + 15 % IVA. Se vincula a Contífico por código; si un
 * código no está activo allí, lo avisa (la factura caería en el genérico CAUTOR).
 * Si un producto ya existe por nombre, no lo toca. Stock en 0: se vende igual y el conteo
 * corrige (pedido del 21-nov). Sin --apply solo muestra lo que haría.
 *
 *   vercel env run -e production -- npx ts-node --transpile-only src/scripts/add-souvenirs.ts [--apply]
 */
import mongoose from "mongoose";
import { Product } from "../models/product.model";
import { User } from "../models/user.model";
import { contificoProducts } from "../services/contifico.service";

// [código Contífico, nombre en Treasure, PVP sin IVA en la plantilla, precio con IVA]
const SOUVENIRS: Array<[string, string, number, number]> = [
  ["CA", "Camiseta diseño", 24.34, 27.99],
  ["CD", "Cepillo de dientes", 2.6, 2.99],
  ["MB", "Medias de bebé", 13.9, 15.99],
  ["MCA", "Medias canilleras adulto", 11.3, 13.0],
  ["MTAA", "Medias taloneras adulto", 8.69, 9.99],
  ["MTOA", "Medias tobilleras adulto", 8.69, 9.99],
  ["PIJ", "Pijama", 26.08, 29.99],
  ["ROFF", "Repelente Off", 4.69, 5.39],
  ["VS", "Visera", 12, 13.8],
  ["GO", "Gorra", 17.38, 19.99],
  ["HOD", "Hoodie", 48.69, 55.99],
  ["BS", "Bloqueador solar", 18.25, 20.99],
  ["PD", "Pasta de dientes", 1.73, 1.99],
];

// Autocomprobación: el precio con IVA es el PVP sin IVA × 1,15 redondeado al centavo.
for (const [code, , net, gross] of SOUVENIRS) {
  if (Math.abs(Math.round(net * 115) / 100 - gross) > 0.005) throw new Error(`Precio mal calculado: ${code}`);
}

const apply = process.argv.includes("--apply");

async function main() {
  await mongoose.connect(process.env.MONGODB_URI!);
  const owner = await User.findOne({ role: "duena", active: true }).sort({ createdAt: 1 });
  if (!owner) throw new Error("No hay usuario Gerencia para registrar el alta");
  const remote = await contificoProducts(true).catch((e) => {
    console.log(`Contífico no respondió (${e?.message}); se crean sin vincular.`);
    return [];
  });
  console.log(apply ? "Aplicando:" : "Simulación (usa --apply):");
  for (const [code, name, , price] of SOUVENIRS) {
    const c = remote.find((p) => p.codigo === code && p.estado === "A");
    const link = c ? `Contífico ${code} (pvp sin IVA ${c.pvp ?? "—"})` : `OJO: ${code} no está activo en Contífico`;
    if (await Product.exists({ name })) {
      console.log(`  Ya existe: ${name}`);
      continue;
    }
    console.log(`  ${name} $${price.toFixed(2)} · ${link}`);
    if (!apply) continue;
    await Product.create({
      name,
      category: "souvenir",
      icon: "souvenir",
      kind: "fisico",
      sellable: true,
      stockUnit: "unidad",
      containerSize: 1,
      containerLabel: "unidad",
      warehouseStock: 0,
      onboardStock: 0,
      active: true,
      price,
      contificoId: c?.id ?? "",
      contificoCode: code,
      createdBy: owner._id,
      priceHistory: [{ price, changedBy: owner._id, at: new Date() }],
    });
  }
  await mongoose.disconnect();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
