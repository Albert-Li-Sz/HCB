export const schoolKey = (name: string) => name.normalize('NFKC').trim().toLowerCase().replace(/\s+/g, ' ');

export function schoolLogoUrl(id?: string) {
    if (id && /^[0-9a-f]{12}$/.test(id)) return `/hydro-resolver/logos/${id}.webp`;
    if (id && /^[0-9a-f]{64}$/.test(id)) return `/xcpcio-school-logos/${id}.png`;
    return '';
}
