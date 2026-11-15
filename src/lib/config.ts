export const config = {
  supabaseUrl: (import.meta.env.VITE_SUPABASE_URL as string | undefined) ?? '',
  supabaseAnonKey: (import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined) ?? '',
  matrixBaseUrl: ((import.meta.env.VITE_MATRIX_BASE_URL as string | undefined) ?? '').replace(/\/+$/, ''),
  turnUrl: (import.meta.env.VITE_TURN_URL as string | undefined) ?? '',
  turnUsername: (import.meta.env.VITE_TURN_USERNAME as string | undefined) ?? '',
  turnCredential: (import.meta.env.VITE_TURN_CREDENTIAL as string | undefined) ?? '',
};

export const missingConfig = (): string[] => {
  const out: string[] = [];
  if (!config.supabaseUrl) out.push('VITE_SUPABASE_URL');
  if (!config.supabaseAnonKey) out.push('VITE_SUPABASE_ANON_KEY');
  if (!config.matrixBaseUrl) out.push('VITE_MATRIX_BASE_URL');
  return out;
};
