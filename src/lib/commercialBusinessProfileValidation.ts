export type EditableBusinessProfile = {
  business_name: string;
  contact_email: string;
  contact_phone: string | null;
};

export function validateBusinessProfile(input: EditableBusinessProfile): EditableBusinessProfile {
  const business_name = input.business_name.trim();
  const contact_email = input.contact_email.trim().toLowerCase();
  const contact_phone = input.contact_phone?.trim() || null;
  if (!business_name || business_name.length > 200 ||
      !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(contact_email) || contact_email.length > 254 ||
      (contact_phone?.length ?? 0) > 40) {
    throw new Error('INVALID_BUSINESS_PROFILE');
  }
  return { business_name, contact_email, contact_phone };
}
