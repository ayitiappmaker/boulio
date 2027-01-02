import { useEffect, useState } from 'react';
import { Image, Platform, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useLocalSearchParams } from 'expo-router';
import { getPublicStore, storeSlugFromHostname, type PublicStore } from '@/lib/commercialStore';
import { listPublicStoreProducts, type PublicStoreProduct } from '@/lib/commercialStoreProducts';
import { StoreShopping } from '@/components/store/StoreShopping';

export default function Storefront() {
  const { slug: pathSlug } = useLocalSearchParams<{ slug: string }>();
  const hostname = Platform.OS === 'web' && typeof window !== 'undefined' ? window.location.hostname : '';
  const hostSlug = storeSlugFromHostname(hostname);
  const slug = hostSlug ?? (['localhost', '127.0.0.1', 'app.boulio.app'].includes(hostname) ? pathSlug : null);
  const [store, setStore] = useState<PublicStore | null>(null);
  const [products, setProducts] = useState<PublicStoreProduct[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const [offset, setOffset] = useState(0);
  const [reloadToken, setReloadToken] = useState(0);

  useEffect(() => { setOffset(0); }, [slug]);
  useEffect(() => {
    let live = true;
    setLoading(true); setError(false); setProducts([]);
    void (async () => {
      const publishedStore = await getPublicStore(slug ?? '');
      const visibleProducts = publishedStore ? await listPublicStoreProducts(slug ?? '', offset) : [];
      if (live) { setStore(publishedStore); setProducts(visibleProducts); }
    })().catch(() => { if (live) { setStore(null); setError(true); } }).finally(() => { if (live) setLoading(false); });
    return () => { live = false; };
  }, [slug, offset, reloadToken]);

  return <ScrollView contentContainerStyle={styles.page}>
    <View style={styles.content}>
      {loading && !store ? <Text style={styles.message}>Loading store…</Text> : error && !store ? <Text accessibilityRole="alert" style={styles.message}>Store could not be loaded.</Text> : store ? <>
        <View style={styles.hero}>
          {store.logo_url ? <Image source={{ uri: store.logo_url }} style={styles.logo} resizeMode="contain" /> : null}
          <Text style={styles.name}>{store.display_name}</Text>
          {!!store.description && <Text style={styles.description}>{store.description}</Text>}
        </View>
        {loading ? <Text style={styles.message}>Refreshing products…</Text> : null}
        {slug ? <StoreShopping slug={slug} products={products} offset={offset} onPage={setOffset} onRefresh={() => setReloadToken(current => current + 1)} /> : null}
      </> : <Text style={styles.message}>Store unavailable</Text>}
    </View>
  </ScrollView>;
}
const styles = StyleSheet.create({
  page: { flexGrow: 1, alignItems: 'center', padding: 24, backgroundColor: '#f7f9fc' },
  content: { width: '100%', maxWidth: 1120, gap: 24 },
  hero: { padding: 32, backgroundColor: '#fff', borderRadius: 16, gap: 16 },
  logo: { width: 120, height: 120 }, name: { fontSize: 32, fontWeight: '700', color: '#172b4d' },
  description: { fontSize: 16, color: '#42526e' },
  message: { fontSize: 16, color: '#42526e' },
});
