// Nombre de archivo de los PDF: Factura_<YYYYMMDD>_<CLIENTE>.pdf

/**
 * Deja el nombre del cliente apto para un nombre de archivo.
 *
 * Saca acentos y diacriticos (via descomposicion NFD, que separa la letra de
 * su marca, y descarte del rango combining), comillas, y cualquier cosa que no
 * sea alfanumerico. Los espacios y la puntuacion interna colapsan a un guion,
 * que se usa como separador de palabras para no pisar el guion bajo, que separa
 * los campos del nombre.
 *
 *   "Ñandú's Café S.A."  ->  "Nandus-Cafe-S-A"
 *   "ACME  Inc."         ->  "ACME-Inc"
 */
export function limpiarNombre(nombre: string, largoMaximo = 60): string {
  const limpio = nombre
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    // La ñ y la ç no siempre descomponen segun la fuente del texto.
    .replace(/[ñŋ]/g, 'n')
    .replace(/[ÑŊ]/g, 'N')
    .replace(/[çć]/g, 'c')
    .replace(/[ÇĆ]/g, 'C')
    // Las comillas y apostrofes se borran en vez de volverse separador:
    // "Ñandú's" tiene que dar "Nandus", no "Nandu-s".
    .replace(/['’‘`´"“”]/g, '')
    .replace(/[^A-Za-z0-9]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '');

  return limpio.slice(0, largoMaximo).replace(/-+$/, '');
}

/** `Factura_20261006_ACME-Inc.pdf` */
export function nombreArchivoFactura(fecha: string, cliente: string): string {
  const nombre = limpiarNombre(cliente) || 'cliente';
  return `Factura_${fecha}_${nombre}.pdf`;
}
