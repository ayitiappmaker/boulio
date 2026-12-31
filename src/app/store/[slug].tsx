import { useEffect, useState } from 'react';
import { Image, Platform, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useLocalSearchParams } from 'expo-router';
import { getPublicStore, storeSlugFromHostname, type PublicStore } from '@/lib/commercialStore';

export default function Storefront() {
 const { slug: pathSlug } = useLocalSearchParams<{slug:string}>();
 const hostname = Platform.OS === 'web' && typeof window !== 'undefined' ? window.location.hostname : '';
 const hostSlug = storeSlugFromHostname(hostname);
 const slug = hostSlug ?? (['localhost','127.0.0.1','app.boulio.app'].includes(hostname) ? pathSlug : null);
 const [store, setStore] = useState<PublicStore | null>(null);
 const [loading, setLoading] = useState(true);
 useEffect(() => { let live=true; setLoading(true); void getPublicStore(slug ?? '').then(value => { if(live) setStore(value); }).catch(() => { if(live) setStore(null); }).finally(() => { if(live) setLoading(false); }); return () => { live=false; }; },[slug]);
 return <ScrollView contentContainerStyle={s.page}><View style={s.card}>{loading ? <Text>Loading store…</Text> : store ? <>{store.logo_url ? <Image source={{uri:store.logo_url}} style={s.logo} resizeMode="contain" /> : null}<Text style={s.name}>{store.display_name}</Text><Text style={s.description}>{store.description}</Text></> : <Text>Store unavailable</Text>}</View></ScrollView>;
}
const s=StyleSheet.create({page:{flexGrow:1,alignItems:'center',padding:40,backgroundColor:'#f7f9fc'},card:{width:'100%',maxWidth:760,padding:32,backgroundColor:'#fff',borderRadius:16,gap:20},logo:{width:120,height:120},name:{fontSize:32,fontWeight:'700',color:'#172b4d'},description:{fontSize:16,color:'#42526e'}});
