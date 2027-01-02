import { useEffect, useState } from 'react';
import { Image, Platform, Pressable, ScrollView, StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import { useLocalSearchParams } from 'expo-router';
import { getPublicStore, storeSlugFromHostname, type PublicStore } from '@/lib/commercialStore';
import { listPublicStoreProducts, type PublicStoreProduct } from '@/lib/commercialStoreProducts';

export default function Storefront() {
  const { slug: pathSlug } = useLocalSearchParams<{ slug: string }>();
  const hostname = Platform.OS === 'web' && typeof window !== 'undefined' ? window.location.hostname : '';
  const hostSlug = storeSlugFromHostname(hostname);
  const slug = hostSlug ?? (['localhost', '127.0.0.1', 'app.boulio.app'].includes(hostname) ? pathSlug : null);
  const { width } = useWindowDimensions();
  const [store, setStore] = useState<PublicStore | null>(null);
  const [products, setProducts] = useState<PublicStoreProduct[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const [offset, setOffset] = useState(0);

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
  }, [slug, offset]);

  return <ScrollView contentContainerStyle={styles.page}>
    <View style={styles.content}>
      {loading ? <Text style={styles.message}>Loading store…</Text> : error ? <Text accessibilityRole="alert" style={styles.message}>Store could not be loaded.</Text> : store ? <>
        <View style={styles.hero}>
          {store.logo_url ? <Image source={{ uri: store.logo_url }} style={styles.logo} resizeMode="contain" /> : null}
          <Text style={styles.name}>{store.display_name}</Text>
          {!!store.description && <Text style={styles.description}>{store.description}</Text>}
        </View>
        <Text style={styles.sectionTitle}>Products</Text>
        {products.length === 0 ? <Text style={styles.message}>No products available right now.</Text> : <View style={styles.grid}>
          {products.map(product => <View key={product.id} style={[styles.card, { width: width < 640 ? '100%' : width < 1000 ? '48%' : '31%' }]}>
            {product.image_url ? <Image source={{ uri: product.image_url }} style={styles.productImage} resizeMode="cover" /> : <View style={styles.placeholder}><Text style={styles.placeholderText}>◇</Text></View>}
            <View style={styles.cardBody}><Text style={styles.productName}>{product.name}</Text><Text style={styles.price}>{(product.price_cents / 100).toFixed(2)} {product.currency}</Text><Text style={styles.productDescription} numberOfLines={3}>{product.description}</Text></View>
          </View>)}
        </View>}
        <View style={styles.pager}>{offset > 0 ? <Pressable accessibilityRole="button" onPress={() => setOffset(Math.max(0, offset - 40))}><Text style={styles.pagerText}>Previous</Text></Pressable> : null}{products.length === 40 ? <Pressable accessibilityRole="button" onPress={() => setOffset(offset + 40)}><Text style={styles.pagerText}>Next</Text></Pressable> : null}</View>
      </> : <Text style={styles.message}>Store unavailable</Text>}
    </View>
  </ScrollView>;
}
const styles = StyleSheet.create({
  page: { flexGrow: 1, alignItems: 'center', padding: 24, backgroundColor: '#f7f9fc' },
  content: { width: '100%', maxWidth: 1120, gap: 24 },
  hero: { padding: 32, backgroundColor: '#fff', borderRadius: 16, gap: 16 },
  logo: { width: 120, height: 120 }, name: { fontSize: 32, fontWeight: '700', color: '#172b4d' },
  description: { fontSize: 16, color: '#42526e' }, sectionTitle: { fontSize: 24, fontWeight: '700', color: '#172b4d' },
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: 16 },
  card: { backgroundColor: '#fff', borderRadius: 14, overflow: 'hidden', minWidth: 220 },
  productImage: { width: '100%', height: 180 }, placeholder: { height: 180, alignItems: 'center', justifyContent: 'center', backgroundColor: '#e9eef3' },
  placeholderText: { fontSize: 48, color: '#8a9bab' }, cardBody: { padding: 18, gap: 9 },
  productName: { fontSize: 18, fontWeight: '600', color: '#172b4d' }, price: { fontSize: 16, fontWeight: '700', color: '#08664c' },
  productDescription: { fontSize: 14, color: '#42526e' }, message: { fontSize: 16, color: '#42526e' },
  pager: { flexDirection: 'row', gap: 24 }, pagerText: { color: '#08664c', fontWeight: '600' },
});
