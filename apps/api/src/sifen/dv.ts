/**
 * Dígito verificador módulo 11 (algoritmo oficial de la DNIT/SET).
 * Se usa para el DV del RUC y para el último dígito del CDC.
 * Los caracteres no numéricos se reemplazan por su código ASCII.
 */
export function calcularDV(numero: string, baseMax = 11): number {
  const normalizado = numero
    .toUpperCase()
    .split('')
    .map((c) => (c >= '0' && c <= '9' ? c : String(c.charCodeAt(0))))
    .join('');

  let total = 0;
  let k = 2;
  for (let i = normalizado.length - 1; i >= 0; i--) {
    if (k > baseMax) k = 2;
    total += Number(normalizado[i]) * k;
    k++;
  }
  const resto = total % 11;
  return resto > 1 ? 11 - resto : 0;
}
