import { useEffect, useState } from 'react';
import { Linking, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import * as Clipboard from 'expo-clipboard';
import { useLanguage } from '@/lib/i18n';
import { getStore, normalizeStoreSlug, saveStore, type Store } from '@/lib/commercialStore';
import { BusinessColors as C, BusinessFonts as F, BusinessStyles } from './businessTheme';

const copy = {
 en: ['Store name','Store subdomain','Description','Logo URL (optional)','Publish store','Save store','Copy storefront link','Open storefront','Store saved.','Could not save store. Check the slug and try again.'],
 ht: ['Non boutik','Sou-domèn boutik','Deskripsyon','URL logo (opsyonèl)','Pibliye boutik','Anrejistre boutik','Kopye lyen boutik','Louvri boutik','Boutik anrejistre.','Pa kapab anrejistre boutik la.'],
 fr: ['Nom de la boutique','Sous-domaine','Description','URL du logo (facultatif)','Publier','Enregistrer','Copier le lien','Ouvrir la boutique','Boutique enregistrée.','Impossible d’enregistrer la boutique.'],
 es: ['Nombre de tienda','Subdominio','Descripción','URL del logo (opcional)','Publicar','Guardar tienda','Copiar enlace','Abrir tienda','Tienda guardada.','No se pudo guardar la tienda.'],
 pt: ['Nome da loja','Subdomínio','Descrição','URL do logotipo (opcional)','Publicar','Salvar loja','Copiar link','Abrir loja','Loja salva.','Não foi possível salvar a loja.'],
};
export function CommercialStoreSettings({ accountId, businessName }: { accountId: string; businessName: string }) {
 const language = useLanguage();
 const d = copy[language as keyof typeof copy] ?? copy.ht;
 const [store, setStore] = useState<Store>({ slug: '', display_name: businessName, description: '', logo_url: null, is_active: false });
 const [saved, setSaved] = useState(false);
 const [busy, setBusy] = useState(false);
 const [message, setMessage] = useState('');
 useEffect(() => { let live = true; void getStore(accountId).then(value => { if (live && value) { setStore(value); setSaved(true); } }).catch(() => { if (live) setMessage(d[9]); }); return () => { live = false; }; }, [accountId]);
 const link = `https://${store.slug}.boulio.app`;
 const update = (field: keyof Store, value: string | boolean | null) => { setStore(current => ({ ...current, [field]: value })); setMessage(''); };
 const save = async () => { setBusy(true); try { await saveStore(accountId, { ...store, slug: normalizeStoreSlug(store.slug) }); setStore(current => ({ ...current, slug: normalizeStoreSlug(current.slug) })); setSaved(true); setMessage(d[8]); } catch { setMessage(d[9]); } finally { setBusy(false); } };
 return <View style={s.container}>
  {([['display_name',d[0]],['slug',d[1]],['description',d[2]],['logo_url',d[3]]] as const).map(([field,label]) => <View key={field} style={s.field}><Text style={s.label}>{label}</Text><TextInput accessibilityLabel={label} style={BusinessStyles.input} value={store[field] ?? ''} autoCapitalize={field === 'slug' || field === 'logo_url' ? 'none' : 'sentences'} onChangeText={value => update(field,value)} /></View>)}
  <Pressable accessibilityRole="checkbox" accessibilityState={{ checked: store.is_active }} onPress={() => update('is_active',!store.is_active)}><Text style={s.label}>{store.is_active ? '☑' : '☐'} {d[4]}</Text></Pressable>
  <Pressable accessibilityRole="button" disabled={busy} style={BusinessStyles.primaryButton} onPress={() => void save()}><Text style={BusinessStyles.primaryButtonText}>{d[5]}</Text></Pressable>
  {saved && <View style={s.actions}><Pressable accessibilityRole="button" onPress={() => void Clipboard.setStringAsync(link)}><Text style={s.link}>{d[6]}</Text></Pressable><Pressable accessibilityRole="link" onPress={() => void Linking.openURL(link)}><Text style={s.link}>{d[7]}</Text></Pressable></View>}
  {!!message && <Text accessibilityRole="alert" style={s.label}>{message}</Text>}
 </View>;
}
const s = StyleSheet.create({ container: { backgroundColor:C.white,borderColor:C.border,borderWidth:1,borderRadius:16,padding:20,gap:16 }, field:{gap:7},label:{color:C.ink,fontFamily:F.medium},actions:{flexDirection:'row',gap:20,flexWrap:'wrap'},link:{color:C.primary,fontFamily:F.medium} });
