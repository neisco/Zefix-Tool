import { NextResponse } from 'next/server';
import { calculateConfidence } from '@/lib/matching';
import type { ZefixFirm } from '@/types';

interface ZefixSearchFirm {
  name?: string;
  ehraid?: number;
  uid?: string;
  uidFormatted?: string;
  legalSeat?: string;
  legalFormId?: number;
  status?: string;
}

// Zefix liefert Treffer alphabetisch und standardmässig nur 50 Stück
const MAX_SEARCH_RESULTS = 500;
const MAX_DETAIL_RESULTS = 5;

// Rechtsformen gemäss https://www.zefix.ch/ZefixREST/api/v1/legalForm.json
const LEGAL_FORMS: Record<number, string> = {
  1: 'Einzelunternehmen',
  2: 'Kollektivgesellschaft',
  3: 'Aktiengesellschaft',
  4: 'Gesellschaft mit beschränkter Haftung',
  5: 'Genossenschaft',
  6: 'Verein',
  7: 'Stiftung',
  8: 'Institut des öffentlichen Rechts',
  9: 'Zweigniederlassung',
  10: 'Kommanditgesellschaft',
  11: 'Zweigniederlassung einer ausl. Gesellschaft',
  12: 'Kommanditaktiengesellschaft',
  13: 'Besondere Rechtsform',
  14: 'Gemeinderschaft',
  15: 'Investmentgesellschaft mit festem Kapital',
  16: 'Investmentgesellschaft mit variablem Kapital',
  17: 'Kommanditgesellschaft für kollektive Kapitalanlagen',
  18: 'Nichtkaufmännische Prokura',
};

// Einfaches In-Memory Cache für die aktuelle Session (funktioniert auf Vercel pro Serverless-Instanz temporär)
const cache = new Map<string, ZefixFirm[]>();

export async function POST(request: Request) {
  try {
    const body = await request.json();
    const { name, ort } = body;

    if (!name) {
      return NextResponse.json({ error: 'Name ist erforderlich' }, { status: 400 });
    }

    const cacheKey = `${name}_${ort || ''}`.toLowerCase();
    
    if (cache.has(cacheKey)) {
      return NextResponse.json({ results: cache.get(cacheKey) });
    }

    // 1. Suche nach der Firma über die öffentliche Zefix API
    const zefixResponse = await fetch('https://www.zefix.ch/ZefixREST/api/v1/firm/search.json', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Accept': 'application/json, text/plain, */*'
      },
      body: JSON.stringify({
        name: name,
        languageKey: 'de',
        deletedFirms: false,
        exactMatch: false,
        maxEntries: MAX_SEARCH_RESULTS,
        offset: 0
      })
    });

    // Zefix meldet «keine Treffer» als 404 mit eigenem Fehlercode
    if (zefixResponse.status === 404) {
      const errorBody = await zefixResponse.json().catch(() => null);
      if (errorBody?.error?.code === 'API.ZFR.SEARCH.NORESULT') {
        cache.set(cacheKey, []);
        return NextResponse.json({ results: [] });
      }
    }

    if (!zefixResponse.ok) {
      if (zefixResponse.status === 429) {
        return NextResponse.json({ error: 'Rate Limit überschritten. Bitte warten.' }, { status: 429 });
      }
      throw new Error(`Zefix API Fehler: ${zefixResponse.statusText}`);
    }

    const data = await zefixResponse.json();
    const results: ZefixSearchFirm[] = Array.isArray(data) ? data : (data.list || []);
    
    // Zuerst nach Übereinstimmung sortieren, dann nur für die besten Treffer
    // die Adressen holen (um Rate Limits zu schonen)
    const topResults = results
      .map(firm => ({
        firm,
        score: calculateConfidence(name, ort || '', firm.name || '', firm.legalSeat || '')
      }))
      .sort((a, b) => b.score - a.score)
      .slice(0, MAX_DETAIL_RESULTS)
      .map(({ firm }) => firm);
    
    const mappedResults = await Promise.all(topResults.map(async (firm): Promise<ZefixFirm> => {
      let fullAddress = '';
      
      try {
        if (firm.ehraid) {
          const detailRes = await fetch(`https://www.zefix.ch/ZefixREST/api/v1/firm/${firm.ehraid}`);
          if (detailRes.ok) {
            const detailData = await detailRes.json();
            if (detailData.address) {
              const { street, houseNumber, swissZipCode, town, careOf } = detailData.address;
              const streetStr = [street, houseNumber].filter(Boolean).join(' ');
              const townStr = [swissZipCode, town].filter(Boolean).join(' ');
              // careOf enthält das «c/o» teils bereits
              const careOfStr = careOf ? `c/o ${careOf.replace(/^c\/o\s*/i, '')}` : '';
              fullAddress = [careOfStr, streetStr, townStr].filter(Boolean).join(', ');
            }
          }
        }
      } catch {
        console.error('Fehler beim Abrufen der Adresse für', firm.ehraid);
      }

      return {
        uid: firm.uidFormatted || firm.uid || String(firm.ehraid ?? ''),
        ehraid: firm.ehraid,
        name: firm.name || '',
        address: fullAddress || firm.legalSeat || '',
        legalForm: LEGAL_FORMS[firm.legalFormId ?? 0] || '',
        status: firm.status || 'Aktiv',
        canton: '',
        municipality: firm.legalSeat || ''
      };
    }));

    // Speichere in Cache
    cache.set(cacheKey, mappedResults);

    return NextResponse.json({ results: mappedResults });
  } catch (error) {
    console.error('Zefix API Route Error:', error);
    return NextResponse.json({ error: (error instanceof Error && error.message) || 'Interner Serverfehler' }, { status: 500 });
  }
}
