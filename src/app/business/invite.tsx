import { useEffect, useState } from 'react';
import { ActivityIndicator, Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import { useRouter } from 'expo-router';
import { BusinessLayout } from '@/components/business/BusinessLayout';
import { BusinessColors as C, BusinessFonts as F } from '@/components/business/businessTheme';
import { getCurrentSession } from '@/lib/auth';
import { acceptAgentInvitation } from '@/lib/commercialAgentInvitations';
import { clearAgentInvitationToken, getAgentInvitationToken } from '@/lib/commercialAgentInvitationIntent';
import { useLanguage } from '@/lib/i18n';

const copy = {
  en: { title: 'Agent invitation', intro: 'Sign in or create your own account to accept this invitation.', signIn: 'Sign in', create: 'Create an account', accept: 'Accept invitation', pending: 'Invitation accepted. Your operator must activate your agent access.', invalid: 'This invitation is missing or invalid. Ask the operator for a new link.', error: 'This invitation could not be accepted. It may have expired, been used, or belong to another email.', retry: 'Retry' },
  ht: { title: 'Envitasyon ajan', intro: 'Konekte oswa kreye kont pa ou pou aksepte envitasyon sa a.', signIn: 'Konekte', create: 'Kreye yon kont', accept: 'Aksepte envitasyon', pending: 'Envitasyon an aksepte. Operatè a dwe aktive aksè ajan ou.', invalid: 'Envitasyon sa a manke oswa li pa valab. Mande operatè a yon nouvo lyen.', error: 'Pa kapab aksepte envitasyon sa a. Li ka ekspire, deja itilize, oswa pou yon lòt imèl.', retry: 'Eseye ankò' },
  fr: { title: 'Invitation agent', intro: 'Connectez-vous ou créez votre propre compte pour accepter cette invitation.', signIn: 'Se connecter', create: 'Créer un compte', accept: 'Accepter l’invitation', pending: 'Invitation acceptée. L’opérateur doit activer votre accès agent.', invalid: 'Invitation absente ou invalide. Demandez un nouveau lien.', error: 'Impossible d’accepter cette invitation. Elle peut être expirée, utilisée ou destinée à une autre adresse.', retry: 'Réessayer' },
  es: { title: 'Invitación de agente', intro: 'Inicia sesión o crea tu propia cuenta para aceptar esta invitación.', signIn: 'Iniciar sesión', create: 'Crear cuenta', accept: 'Aceptar invitación', pending: 'Invitación aceptada. El operador debe activar tu acceso.', invalid: 'Falta la invitación o no es válida. Solicita otro enlace.', error: 'No se pudo aceptar. Puede haber vencido, usado o pertenecer a otro correo.', retry: 'Reintentar' },
  pt: { title: 'Convite de agente', intro: 'Entre ou crie sua própria conta para aceitar este convite.', signIn: 'Entrar', create: 'Criar conta', accept: 'Aceitar convite', pending: 'Convite aceito. A operadora deve ativar seu acesso.', invalid: 'Convite ausente ou inválido. Peça um novo link.', error: 'Não foi possível aceitar. Pode estar expirado, usado ou destinado a outro e-mail.', retry: 'Tentar novamente' },
};

export default function BusinessInviteScreen() {
  const router = useRouter();
  const language = useLanguage();
  const d = copy[language as keyof typeof copy] ?? copy.ht;
  const [token, setToken] = useState<string | null>(null);
  const [signedIn, setSignedIn] = useState(false);
  const [checking, setChecking] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [result, setResult] = useState<'pending' | 'error' | null>(null);

  useEffect(() => {
    let active = true;
    setToken(getAgentInvitationToken());
    void getCurrentSession().then(session => { if (active) setSignedIn(Boolean(session)); })
      .catch(() => { if (active) setSignedIn(false); })
      .finally(() => { if (active) setChecking(false); });
    return () => { active = false; };
  }, []);

  const accept = async () => {
    if (!token || submitting) return;
    setSubmitting(true); setResult(null);
    try { await acceptAgentInvitation(token); clearAgentInvitationToken(); setResult('pending'); }
    catch { setResult('error'); }
    finally { setSubmitting(false); }
  };

  return <BusinessLayout contentContainerStyle={s.container}>
    <View style={s.card}>
      <Text style={s.title}>{d.title}</Text>
      {checking && <ActivityIndicator color={C.primary} />}
      {!checking && Platform.OS !== 'web' && <Text style={s.text}>{d.invalid}</Text>}
      {!checking && Platform.OS === 'web' && !token && <Text accessibilityRole="alert" style={s.text}>{d.invalid}</Text>}
      {!checking && token && result === 'pending' && <Text accessibilityRole="alert" style={s.text}>{d.pending}</Text>}
      {!checking && token && result !== 'pending' && <>
        <Text style={s.text}>{d.intro}</Text>
        {!signedIn ? <View style={s.actions}>
          <Pressable accessibilityRole="button" onPress={() => router.push({ pathname: '/business/login', params: { invitation: '1' } })} style={s.button}><Text style={s.buttonText}>{d.signIn}</Text></Pressable>
          <Pressable accessibilityRole="button" onPress={() => router.push({ pathname: '/business/login', params: { invitation: '1', mode: 'signUp' } })} style={s.button}><Text style={s.buttonText}>{d.create}</Text></Pressable>
        </View> : <Pressable accessibilityRole="button" disabled={submitting} onPress={() => void accept()} style={s.button}><Text style={s.buttonText}>{result === 'error' ? d.retry : d.accept}</Text></Pressable>}
        {result === 'error' && <Text accessibilityRole="alert" style={s.error}>{d.error}</Text>}
      </>}
    </View>
  </BusinessLayout>;
}

const s = StyleSheet.create({
  container: { justifyContent: 'center', padding: 20 },
  card: { width: '100%', maxWidth: 520, alignSelf: 'center', backgroundColor: C.white, borderWidth: 1, borderColor: C.border, borderRadius: 16, padding: 24, gap: 18 },
  title: { color: C.ink, fontFamily: F.semiBold, fontSize: 28 },
  text: { color: C.ink, fontFamily: F.regular, fontSize: 16 },
  error: { color: C.danger, fontFamily: F.regular, fontSize: 15 },
  actions: { gap: 12 },
  button: { backgroundColor: C.primary, borderRadius: 100, paddingHorizontal: 20, paddingVertical: 13, alignItems: 'center' },
  buttonText: { color: C.white, fontFamily: F.medium, fontSize: 15 },
});
