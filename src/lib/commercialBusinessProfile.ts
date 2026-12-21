import { supabase } from '@/lib/supabase';
import { getCurrentSession } from '@/lib/auth';
import { validateBusinessProfile, type EditableBusinessProfile } from './commercialBusinessProfileValidation';
export { validateBusinessProfile } from './commercialBusinessProfileValidation';

export type CommercialBusinessProfile = {
  business_name: string;
  contact_email: string;
  contact_phone: string | null;
  account_type: 'retailer' | 'operator';
  status: 'active';
  owner_email: string;
};

export async function getCommercialBusinessProfile(accountId: string): Promise<CommercialBusinessProfile> {
  if (!supabase) throw new Error('SUPABASE_UNAVAILABLE');
  const session = await getCurrentSession();
  if (!session?.user.email || !session.user.email_confirmed_at) throw new Error('AUTHENTICATION_REQUIRED');
  const { data: allowed, error: accessError } = await supabase.rpc('commercial_has_access', {
    p_account_id: accountId, p_owner_only: true,
  });
  if (accessError || allowed !== true) throw new Error('COMMERCIAL_OWNER_REQUIRED');
  const { data, error } = await supabase.from('commercial_accounts')
    .select('business_name, contact_email, contact_phone, account_type, status')
    .eq('id', accountId).single();
  if (error || !data || data.status !== 'active' || !['retailer', 'operator'].includes(data.account_type)) {
    throw new Error('BUSINESS_PROFILE_UNAVAILABLE');
  }
  return { ...data, owner_email: session.user.email } as CommercialBusinessProfile;
}

export async function updateCommercialBusinessProfile(accountId: string, input: EditableBusinessProfile) {
  if (!supabase || !await getCurrentSession()) throw new Error('AUTHENTICATION_REQUIRED');
  const valid = validateBusinessProfile(input);
  const { error } = await supabase.rpc('commercial_update_business_profile', {
    p_account_id: accountId,
    p_business_name: valid.business_name,
    p_contact_email: valid.contact_email,
    p_contact_phone: valid.contact_phone,
  });
  if (error) throw new Error('BUSINESS_PROFILE_SAVE_FAILED');
  return getCommercialBusinessProfile(accountId);
}
