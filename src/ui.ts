// Salida por terminal: colores, tablas y formatos de fecha/importe.

const TTY = process.stdout.isTTY === true && process.env.NO_COLOR === undefined;

const codigo = (n: string) => (s: string) => (TTY ? `\x1b[${n}m${s}\x1b[0m` : s);

export const c = {
  bold: codigo('1'),
  dim: codigo('2'),
  rojo: codigo('31'),
  verde: codigo('32'),
  amarillo: codigo('33'),
  azul: codigo('36'),
  magenta: codigo('35'),
};

export function titulo(texto: string): void {
  console.log(`\n${c.bold(texto)}`);
  console.log(c.dim('─'.repeat(Math.min(texto.length, 70))));
}

export function campo(etiqueta: string, valor: string | number, ancho = 22): void {
  console.log(`  ${etiqueta.padEnd(ancho)} ${valor}`);
}

export function aviso(texto: string): void {
  console.log(`${c.amarillo('!')} ${texto}`);
}

export function exito(texto: string): void {
  console.log(`${c.verde('✓')} ${texto}`);
}

export function error(texto: string): void {
  console.error(`${c.rojo('✗')} ${texto}`);
}

/** Imprime filas como tabla alineada. Las columnas se toman de `columnas`. */
export function tabla(filas: Record<string, unknown>[], columnas?: string[]): void {
  if (filas.length === 0) {
    console.log(c.dim('  (sin resultados)'));
    return;
  }
  const cols = columnas ?? [...new Set(filas.flatMap((f) => Object.keys(f)))];
  const texto = (v: unknown) => (v === null || v === undefined ? '' : String(v));
  const anchos = cols.map((col) =>
    Math.max(col.length, ...filas.map((f) => texto(f[col]).length)),
  );
  const linea = (celdas: string[]) =>
    '  ' + celdas.map((v, i) => v.padEnd(anchos[i] ?? 0)).join('  ');
  console.log(c.dim(linea(cols)));
  console.log(c.dim('  ' + anchos.map((a) => '─'.repeat(a)).join('  ')));
  for (const f of filas) console.log(linea(cols.map((col) => texto(f[col]))));
}

// --- Fechas ---------------------------------------------------------------

/** Fecha de hoy en el formato yyyymmdd que usan los dos web services. */
export function hoyArca(): string {
  const d = new Date();
  return (
    String(d.getFullYear()) +
    String(d.getMonth() + 1).padStart(2, '0') +
    String(d.getDate()).padStart(2, '0')
  );
}

/** yyyymmdd -> dd/mm/yyyy, para mostrar. */
export function fechaLegible(yyyymmdd: string): string {
  if (!/^\d{8}$/.test(yyyymmdd)) return yyyymmdd;
  return `${yyyymmdd.slice(6, 8)}/${yyyymmdd.slice(4, 6)}/${yyyymmdd.slice(0, 4)}`;
}

/** Acepta dd/mm/yyyy, yyyy-mm-dd o yyyymmdd y normaliza a yyyymmdd. */
export function normalizarFecha(entrada: string): string {
  const s = entrada.trim();
  if (/^\d{8}$/.test(s)) return s;
  const barras = s.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/);
  if (barras) {
    const [, d, m, a] = barras;
    return `${a}${String(m).padStart(2, '0')}${String(d).padStart(2, '0')}`;
  }
  const iso = s.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (iso) return `${iso[1]}${iso[2]}${iso[3]}`;
  throw new Error(`Fecha invalida: "${entrada}". Formatos: dd/mm/aaaa, aaaa-mm-dd o aaaammdd.`);
}

/** Suma dias a una fecha yyyymmdd. */
export function sumarDias(yyyymmdd: string, dias: number): string {
  const a = Number(yyyymmdd.slice(0, 4));
  const m = Number(yyyymmdd.slice(4, 6));
  const d = Number(yyyymmdd.slice(6, 8));
  const fecha = new Date(a, m - 1, d + dias);
  return (
    String(fecha.getFullYear()) +
    String(fecha.getMonth() + 1).padStart(2, '0') +
    String(fecha.getDate()).padStart(2, '0')
  );
}

// --- Importes -------------------------------------------------------------

const fmtAr = new Intl.NumberFormat('es-AR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export function importe(n: number, moneda?: string): string {
  const s = fmtAr.format(n);
  return moneda ? `${moneda} ${s}` : s;
}

/**
 * Formatea una cotizacion con hasta 6 decimales en el formato local, que es el
 * mismo que se espera tipear: asi el valor sugerido vuelve a entrar sin que el
 * punto decimal se confunda con uno de miles.
 */
export function formatearCtz(n: number): string {
  return n.toLocaleString('es-AR', { maximumFractionDigits: 6 });
}

/**
 * La cotizacion escrita para que el usuario la vuelva a tipear o la acepte con
 * Enter: sin separador de miles.
 *
 * formatearCtz() es para mostrar. Su salida no sirve como valor editable: en
 * es-AR 1520 se escribe "1.520" y, en un campo donde el punto tambien puede ser
 * el separador decimal, al releerlo da 1,52. El valor que sugiere ARCA
 * terminaba rechazado por la validacion 1667 de la propia ARCA.
 */
export function textoCtzEditable(n: number): string {
  return String(n);
}

/**
 * El mensaje de un error en una sola linea, para contextos compactos. Los
 * rechazos de ARCA traen un encabezado y el detalle en las lineas siguientes:
 * quedarse con la primera deja un texto que termina en dos puntos y no dice
 * nada, que es justo cuando mas falta hace saber que contesto ARCA.
 */
export function resumirError(e: unknown): string {
  const texto = e instanceof Error ? e.message : String(e);
  return texto
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .join(' ');
}

/** Marca visual del entorno, para que produccion nunca pase desapercibida. */
export function etiquetaEntorno(entorno: string): string {
  return entorno === 'produccion'
    ? c.rojo(c.bold(' PRODUCCION '))
    : c.azul(' homologacion ');
}
