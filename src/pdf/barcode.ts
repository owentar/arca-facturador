// Codigo de barras de la representacion impresa (RG 1702/2004).
//
// Contenido, 40 digitos:
//   CUIT del emisor          11
//   Codigo de tipo de cbte    2
//   Punto de venta            4
//   CAE                      14
//   Vencimiento del CAE       8  (aaaammdd)
//   Digito verificador        1
//
// Simbologia: "Interleaved 2 of 5" (ITF), que codifica los digitos de a pares
// y por eso exige una cantidad par; los 40 la cumplen.

/**
 * Digito verificador segun el procedimiento de la RG 1702:
 * sumar los digitos de posicion impar, multiplicar por 3, sumar los de
 * posicion par, y tomar lo que falta para llegar al siguiente multiplo de 10.
 */
export function digitoVerificador(digitos: string): number {
  let impares = 0;
  let pares = 0;
  for (let i = 0; i < digitos.length; i++) {
    const d = Number(digitos[i]);
    // Posicion 1-indexada: el indice 0 es la posicion 1, impar.
    if (i % 2 === 0) impares += d;
    else pares += d;
  }
  const total = impares * 3 + pares;
  return (10 - (total % 10)) % 10;
}

export type DatosBarras = {
  cuit: string;
  tipoCbte: number;
  ptoVta: number;
  cae: string;
  /** aaaammdd */
  caeVto: string;
};

/** Los 40 digitos del codigo de barras, verificador incluido. */
export function contenidoBarras(d: DatosBarras): string {
  const base =
    d.cuit.padStart(11, '0') +
    String(d.tipoCbte).padStart(2, '0') +
    String(d.ptoVta).padStart(4, '0') +
    d.cae.padStart(14, '0') +
    d.caeVto.padStart(8, '0');

  if (base.length !== 39) {
    throw new Error(`El codigo de barras deberia tener 39 digitos antes del verificador, tiene ${base.length}: ${base}`);
  }
  if (!/^\d{39}$/.test(base)) {
    throw new Error(`El codigo de barras solo admite digitos: ${base}`);
  }
  return base + String(digitoVerificador(base));
}

// Patrones ITF: para cada digito, cinco modulos angosto (false) o ancho (true).
const PATRONES: readonly (readonly boolean[])[] = [
  [false, false, true, true, false], // 0
  [true, false, false, false, true], // 1
  [false, true, false, false, true], // 2
  [true, true, false, false, false], // 3
  [false, false, true, false, true], // 4
  [true, false, true, false, false], // 5
  [false, true, true, false, false], // 6
  [false, false, false, true, true], // 7
  [true, false, false, true, false], // 8
  [false, true, false, true, false], // 9
];

export type Modulo = { barra: boolean; ancho: boolean };

/**
 * Traduce los digitos a la secuencia de barras y espacios del ITF.
 *
 * El "interleaved" del nombre es literal: de cada par, el primer digito se
 * dibuja en las barras y el segundo en los espacios que quedan entre ellas.
 */
export function modulosItf(digitos: string): Modulo[] {
  if (!/^\d+$/.test(digitos)) throw new Error('ITF solo codifica digitos.');
  if (digitos.length % 2 !== 0) throw new Error('ITF necesita una cantidad par de digitos.');

  const out: Modulo[] = [];
  // Guarda inicial: barra, espacio, barra, espacio, todos angostos.
  for (let i = 0; i < 4; i++) out.push({ barra: i % 2 === 0, ancho: false });

  for (let i = 0; i < digitos.length; i += 2) {
    const barras = PATRONES[Number(digitos[i])] as readonly boolean[];
    const espacios = PATRONES[Number(digitos[i + 1])] as readonly boolean[];
    for (let j = 0; j < 5; j++) {
      out.push({ barra: true, ancho: barras[j] === true });
      out.push({ barra: false, ancho: espacios[j] === true });
    }
  }

  // Guarda final: barra ancha, espacio angosto, barra angosta.
  out.push({ barra: true, ancho: true });
  out.push({ barra: false, ancho: false });
  out.push({ barra: true, ancho: false });
  return out;
}
