// Aritmetica de importes.
//
// ARCA valida que ImpTotal sea igual a la suma de sus componentes y que
// Pro_total_item sea igual a precio * cantidad - bonificacion, tolerando un
// error relativo de 0.01%. Igual conviene no apoyarse en esa tolerancia:
// todas las cuentas se hacen en enteros (centavos, o millonesimos para
// cantidades y precios unitarios) y solo al final se convierte a decimal.

const ESCALAS = new Map<number, number>([
  [2, 100],
  [6, 1_000_000],
]);

function escala(decimales: number): number {
  const e = ESCALAS.get(decimales);
  if (e !== undefined) return e;
  return 10 ** decimales;
}

/** Redondea a `decimales` con redondeo half-up sobre el valor absoluto. */
export function redondear(n: number, decimales = 2): number {
  if (!Number.isFinite(n)) throw new Error(`Importe no finito: ${n}`);
  const f = escala(decimales);
  // El +Number.EPSILON corrige casos como 1.005 que en binario cae apenas por debajo.
  const escalado = n * f;
  const ajustado = escalado + Math.sign(escalado) * Number.EPSILON * Math.abs(escalado);
  return Math.round(ajustado) / f;
}

/** Convierte a entero en la unidad minima (centavos con decimales=2). */
export function aEntero(n: number, decimales = 2): number {
  return Math.round(redondear(n, decimales) * escala(decimales));
}

/** Vuelve de entero en unidad minima a decimal. */
export function aDecimal(entero: number, decimales = 2): number {
  return entero / escala(decimales);
}

/** Formatea para el XML: punto decimal, sin notacion cientifica, sin separador de miles. */
export function fmt(n: number, decimales = 2): string {
  return redondear(n, decimales).toFixed(decimales);
}

/** Suma exacta de una lista de importes decimales. */
export function sumar(valores: number[], decimales = 2): number {
  const total = valores.reduce((acc, v) => acc + aEntero(v, decimales), 0);
  return aDecimal(total, decimales);
}

/**
 * Dado un importe final que ya incluye IVA y la alicuota, devuelve neto e IVA.
 * Se usa en facturas B/C donde el precio de lista es el precio al publico pero
 * el request exige los importes discriminados.
 */
export function desglosarIva(importeConIva: number, alicuota: number): { neto: number; iva: number } {
  const netoEnt = Math.round(aEntero(importeConIva) / (1 + alicuota / 100));
  const neto = aDecimal(netoEnt);
  const iva = aDecimal(aEntero(importeConIva) - netoEnt);
  return { neto, iva };
}

/**
 * Parsea un importe tipeado por el usuario aceptando coma o punto decimal.
 *
 * Si aparecen los dos separadores, el ultimo es el decimal: "1.234,56" y
 * "1,234.56" valen lo mismo. Si aparece uno solo repetido, son de miles:
 * "1.167.609". Un separador unico siempre es decimal, aunque lo sigan tres
 * digitos: "1167.609" son mil ciento sesenta y siete con 609, no un millon.
 * Esa ultima forma es la que devuelve ARCA en las cotizaciones.
 */
export function parsearImporte(entrada: string): number {
  const texto = entrada.trim().replace(/\s/g, '');
  const ultimoPunto = texto.lastIndexOf('.');
  const ultimaComa = texto.lastIndexOf(',');
  const corte = Math.max(ultimoPunto, ultimaComa);
  const unSoloTipo = ultimoPunto < 0 || ultimaComa < 0;
  const repetido = corte >= 0 && texto.split(texto[corte]!).length > 2;
  const limpio =
    corte < 0 || (unSoloTipo && repetido)
      ? texto.replace(/[.,]/g, '')
      : texto.slice(0, corte).replace(/[.,]/g, '') + '.' + texto.slice(corte + 1);
  const n = Number(limpio);
  if (limpio === '' || !Number.isFinite(n)) throw new Error(`No es un numero valido: "${entrada}"`);
  return n;
}
