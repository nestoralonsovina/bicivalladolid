// Address search against the city's Portales (street addresses) layer.
//
// The ArcGIS LIKE is accent-sensitive ("agreda" != "ÁGREDA") and the layer has
// 26k addresses, so we don't text-search the server live. Instead we preload the
// 1.6k distinct street names once, autocomplete them in the browser with accent
// folding, then resolve the chosen (exact, accented) street + house number to a
// point with one targeted query.

import type { LonLat } from "./graph.ts";

const PORTALES =
  "https://gisava.valladolid.es/server/rest/services/Buscar_partido140825/FeatureServer/0/query";

export const fold = (s: string) =>
  s.normalize("NFD").replace(/[̀-ͯ]/g, "").toUpperCase().trim();

interface Street {
  name: string; // "Plaza Mayor" — for display
  key: string; // DESAYTO   — uppercase accented, for exact query
  type: string; // TIPAYTO_ — uppercase via type, for exact query
  folded: string; // accent-stripped "TYPE NAME", for matching
}

const titleCase = (s: string) =>
  s ? s.charAt(0).toUpperCase() + s.slice(1).toLowerCase() : "";

export interface Suggestion {
  street: Street;
  number: number | null;
  label: string;
}

export class Geocoder {
  private streets: Street[] = [];

  async load(): Promise<void> {
    const url =
      `${PORTALES}?where=1%3D1&outFields=DESAYTO,DESAYTO_MI,TIPAYTO_` +
      `&returnDistinctValues=true&returnGeometry=false&orderByFields=DESAYTO&f=json`;
    const data = await (await fetch(url)).json();
    this.streets = (data.features ?? [])
      .map((f: any) => f.attributes)
      .filter((a: any) => a.DESAYTO && a.DESAYTO_MI)
      .map((a: any) => {
        const type = (a.TIPAYTO_ as string) || "";
        const name = (titleCase(type) + " " + a.DESAYTO_MI).trim();
        return {
          name,
          key: a.DESAYTO as string,
          type,
          folded: fold(type + " " + a.DESAYTO_MI),
        };
      });
  }

  /** Split a typed query into street text + optional trailing house number. */
  private parse(q: string): { text: string; number: number | null } {
    const m = q.trim().match(/^(.*?)[,\s]+(\d+)\s*$/);
    if (m) return { text: fold(m[1]), number: parseInt(m[2], 10) };
    return { text: fold(q), number: null };
  }

  suggest(q: string, limit = 7): Suggestion[] {
    const { text, number } = this.parse(q);
    if (text.length < 2) return [];
    const scored = this.streets
      .map((s) => {
        const i = s.folded.indexOf(text);
        if (i < 0) return null;
        return { s, score: i === 0 ? 0 : 1 + i };
      })
      .filter((x): x is { s: Street; score: number } => x !== null)
      .sort((a, b) => a.score - b.score || a.s.name.length - b.s.name.length)
      .slice(0, limit);
    return scored.map(({ s }) => ({
      street: s,
      number,
      label: number ? `${s.name}, ${number}` : s.name,
    }));
  }

  /** Resolve a suggestion to a coordinate. Falls back to the nearest house
   *  number on the street, then to any address on it. */
  async resolve(sug: Suggestion): Promise<LonLat | null> {
    const key = sug.street.key.replace(/'/g, "''");
    const type = sug.street.type.replace(/'/g, "''");
    const base = `${PORTALES}?outFields=NPOL_NUM&returnGeometry=true&outSR=4326&f=json`;
    const where = `DESAYTO='${key}'` + (type ? ` AND TIPAYTO_='${type}'` : "");

    if (sug.number != null) {
      const exact = await this.query(`${base}&where=${where} AND NPOL_NUM=${sug.number}`);
      if (exact.length) return exact[0].pt;
      // nearest number on the street
      const all = await this.query(`${base}&where=${where}`);
      if (all.length) {
        all.sort((a, b) => Math.abs(a.n - sug.number!) - Math.abs(b.n - sug.number!));
        return all[0].pt;
      }
      return null;
    }
    // no number: representative (median) address on the street
    const all = await this.query(`${base}&where=${where}`);
    if (!all.length) return null;
    all.sort((a, b) => a.n - b.n);
    return all[Math.floor(all.length / 2)].pt;
  }

  private async query(url: string): Promise<{ pt: LonLat; n: number }[]> {
    const data = await (await fetch(url)).json();
    return (data.features ?? [])
      .filter((f: any) => f.geometry)
      .map((f: any) => ({
        pt: [f.geometry.x, f.geometry.y] as LonLat,
        n: f.attributes?.NPOL_NUM ?? 0,
      }));
  }
}
