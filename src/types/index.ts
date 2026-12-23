export interface InputRow {
  id: string; // Generierte UUID für interne Referenz
  Name: string;
  Ort: string;
  original: Record<string, unknown>; // Unveränderte Excel-Zeile für den Export
}

export interface ZefixFirm {
  uid: string;
  ehraid?: number;
  name: string;
  address: string;
  legalForm: string;
  status: string;
  canton: string;
  municipality: string;
}

export interface ZefixMatch extends ZefixFirm {
  confidenceScore: number;
}

export type RowStatus = 
  | 'Nicht gesucht' 
  | 'Suche läuft' 
  | 'Gefunden' 
  | 'Mehrere Treffer' 
  | 'Nicht gefunden' 
  | 'Fehler';

export interface EnrichedRow {
  input: InputRow;
  status: RowStatus;
  selectedMatch: ZefixMatch | null;
  possibleMatches: ZefixMatch[];
  selectedForExport: boolean;
  errorMessage?: string;
}
