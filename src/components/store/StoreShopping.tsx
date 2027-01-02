import { useEffect, useRef, useState } from 'react';
import { Image, Pressable, StyleSheet, Text, TextInput, View, useWindowDimensions } from 'react-native';
import type { PublicStoreProduct } from '@/lib/commercialStoreProducts';
import { addCartProduct, cartCount, cartSubtotal, changeCartQuantity, clearCheckoutAttempt, clearStoreCart, getCheckoutAttemptKey, loadStoreCart, saveStoreCart, type CartLine } from '@/lib/storeCart';
import { checkoutSignature, submitStoreOrder, validateCheckoutForm, type CheckoutForm, type OrderConfirmation } from '@/lib/storeCheckout';

const initialForm: CheckoutForm = { name:'', phone:'', email:'', method:'pickup', address:'', notes:'' };
const money = (cents: number, currency: string) => `${(cents / 100).toFixed(2)} ${currency}`;
function checkoutError(message: string) {
  if (message.includes('STORE_PRICE_CHANGED')) return 'A product price changed. Review the current product price, remove the item, and add it again before placing a new order.';
  if (message.includes('INSUFFICIENT_INVENTORY')) return 'There is not enough stock for this order. Reduce the quantity or remove the item.';
  if (message.includes('PRODUCT_UNAVAILABLE')) return 'A product is no longer available at this store. Remove it from the cart.';
  if (message.includes('STORE_UNAVAILABLE')) return 'This store is not accepting orders right now.';
  if (message.includes('ORDER_RATE_LIMIT')) return 'Too many orders were submitted recently. Please try again later.';
  if (message.includes('IDEMPOTENCY_CONFLICT')) return 'Order details changed. Review your cart and try again.';
  return 'We could not confirm your order. You can retry; the same order will not be placed twice.';
}
export function StoreShopping({ slug, products, offset, onPage, onRefresh }: {
  slug: string; products: PublicStoreProduct[]; offset: number; onPage: (offset:number)=>void; onRefresh:()=>void;
}) {
  const { width } = useWindowDimensions();
  const [cartState,setCartState] = useState<{slug:string;lines:CartLine[];ready:boolean}>({slug:'',lines:[],ready:false});
  const [checkoutOpen,setCheckoutOpen] = useState(false);
  const [form,setForm] = useState<CheckoutForm>(initialForm);
  const [submitting,setSubmitting] = useState(false);
  const [error,setError] = useState('');
  const [confirmation,setConfirmation] = useState<OrderConfirmation|null>(null);
  const attemptRef = useRef<{ signature:string; key:string }|null>(null);
  useEffect(() => { let live=true; setCartState({slug,lines:[],ready:false}); setCheckoutOpen(false); setConfirmation(null); setError(''); attemptRef.current=null;
    void loadStoreCart(slug).then(lines=>{ if(live) setCartState({slug,lines,ready:true}); }).catch(()=>{ if(live) setCartState({slug,lines:[],ready:true}); });
    return ()=>{live=false;}; },[slug]);
  useEffect(() => { if(cartState.ready && cartState.slug===slug) void saveStoreCart(slug,cartState.lines); },[cartState,slug]);
  const lines = cartState.slug===slug ? cartState.lines : [];
  const cartReady = cartState.slug===slug && cartState.ready;
  const updateCart=(next:CartLine[])=>{setCartState({slug,lines:next,ready:true});setError('');};
  const placeOrder=async()=>{
    if(submitting) return;
    const input=validateCheckoutForm(form,lines);
    if(!input){setError('Enter your name, a valid phone number, and a delivery address when needed.');return;}
    setSubmitting(true);setError('');
    try {
      const signature=checkoutSignature(input,lines);
      const key=attemptRef.current?.signature===signature ? attemptRef.current.key : await getCheckoutAttemptKey(slug,signature);
      attemptRef.current={signature,key};
      const result=await submitStoreOrder(slug,lines,input,key);
      setConfirmation(result);attemptRef.current=null;setCartState({slug,lines:[],ready:false});
      await Promise.allSettled([clearStoreCart(slug),clearCheckoutAttempt(slug)]);
    } catch (cause) { setError(checkoutError(cause instanceof Error?cause.message:'')); }
    finally { setSubmitting(false); }
  };
  if(confirmation) return <View style={styles.panel}>
    <Text style={styles.heading}>Order received by {confirmation.store_name}</Text>
    <Text style={styles.reference}>Reference: {confirmation.order_reference}</Text>
    <Text style={styles.body}>Status: Pending store confirmation</Text>
    <Text style={styles.body}>Fulfillment: {confirmation.fulfillment_method === 'delivery' ? 'Delivery' : 'Pickup'}</Text>
    {confirmation.items.map((item,index)=><Text key={`${item.name}-${index}`} style={styles.body}>{item.quantity} × {item.name} — {money(item.line_total_cents,confirmation.currency)}</Text>)}
    <Text style={styles.total}>Subtotal: {money(confirmation.subtotal_cents,confirmation.currency)}</Text>
    <Text style={styles.body}>Payment is made directly to the store. No payment has been collected by Boulio. Arrange payment with the store when it confirms your order.</Text>
    {confirmation.fulfillment_method==='delivery' ? <Text style={styles.body}>Any delivery fee must be confirmed by the store and is not included in this subtotal.</Text> : null}
  </View>;
  return <View style={styles.layout}>
    <Text style={styles.heading}>Products</Text>
    {!cartReady ? <Text style={styles.body}>Loading cart…</Text> : null}
    {products.length===0 ? <Text style={styles.body}>No products available right now.</Text> : <View style={styles.grid}>
      {products.map(product=><View key={product.id} style={[styles.card,{width:width<640?'100%':width<1000?'48%':'31%'}]}>
        {product.image_url ? <Image source={{uri:product.image_url}} style={styles.image} resizeMode="cover" /> : <View style={styles.placeholder}><Text style={styles.placeholderText}>◇</Text></View>}
        <View style={styles.cardBody}><Text style={styles.productName}>{product.name}</Text><Text style={styles.price}>{money(product.price_cents,product.currency)}</Text><Text style={styles.body} numberOfLines={3}>{product.description}</Text><Pressable accessibilityRole="button" disabled={!cartReady || submitting} onPress={()=>updateCart(addCartProduct(lines,product))} style={styles.button}><Text style={styles.buttonText}>Add to cart</Text></Pressable></View>
      </View>)}
    </View>}
    <View style={styles.row}>{offset>0?<Pressable accessibilityRole="button" onPress={()=>onPage(Math.max(0,offset-40))}><Text style={styles.link}>Previous products</Text></Pressable>:null}{products.length===40?<Pressable accessibilityRole="button" onPress={()=>onPage(offset+40)}><Text style={styles.link}>Next products</Text></Pressable>:null}</View>
    <View style={styles.panel}>
      <Text style={styles.heading}>Cart ({cartCount(lines)} items)</Text>
      {lines.length===0?<Text style={styles.body}>Your cart is empty.</Text>:<>
        {lines.map(line=><View key={line.id} style={styles.cartLine}><View style={styles.cartDetail}><Text style={styles.productName}>{line.name}</Text><Text style={styles.body}>{money(line.price_cents,line.currency)} each</Text></View><View style={styles.row}><Pressable accessibilityRole="button" accessibilityLabel={`Decrease ${line.name}`} disabled={submitting} onPress={()=>updateCart(changeCartQuantity(lines,line.id,line.quantity-1))}><Text style={styles.link}>−</Text></Pressable><Text style={styles.body}>{line.quantity}</Text><Pressable accessibilityRole="button" accessibilityLabel={`Increase ${line.name}`} disabled={submitting} onPress={()=>updateCart(changeCartQuantity(lines,line.id,line.quantity+1))}><Text style={styles.link}>+</Text></Pressable><Pressable accessibilityRole="button" accessibilityLabel={`Remove ${line.name}`} disabled={submitting} onPress={()=>updateCart(changeCartQuantity(lines,line.id,0))}><Text style={styles.link}>Remove</Text></Pressable></View></View>)}
        <Text style={styles.total}>Subtotal: {money(cartSubtotal(lines),lines[0].currency)}</Text>
        <Text style={styles.body}>Delivery fees, if any, will be confirmed by the store.</Text>
        {!checkoutOpen?<Pressable accessibilityRole="button" style={styles.button} disabled={submitting} onPress={()=>setCheckoutOpen(true)}><Text style={styles.buttonText}>Proceed to checkout</Text></Pressable>:null}
      </>}
    </View>
    {checkoutOpen && lines.length>0 ? <View style={styles.panel}>
      <Text style={styles.heading}>Guest checkout</Text>
      {([['name','Customer name'],['phone','Phone number'],['email','Email (optional)']] as const).map(([field,label])=><View key={field} style={styles.field}><Text style={styles.label}>{label}</Text><TextInput accessibilityLabel={label} value={form[field]} onChangeText={value=>setForm(current=>({...current,[field]:value}))} editable={!submitting} style={styles.input} autoCapitalize={field==='email'?'none':'sentences'} keyboardType={field==='phone'?'phone-pad':field==='email'?'email-address':'default'} /></View>)}
      <View style={styles.row}><Pressable accessibilityRole="radio" accessibilityState={{checked:form.method==='pickup'}} disabled={submitting} onPress={()=>setForm(current=>({...current,method:'pickup',address:''}))}><Text style={styles.link}>{form.method==='pickup'?'◉':'○'} Pickup</Text></Pressable><Pressable accessibilityRole="radio" accessibilityState={{checked:form.method==='delivery'}} disabled={submitting} onPress={()=>setForm(current=>({...current,method:'delivery'}))}><Text style={styles.link}>{form.method==='delivery'?'◉':'○'} Delivery</Text></Pressable></View>
      {form.method==='delivery'?<View style={styles.field}><Text style={styles.label}>Delivery address</Text><TextInput accessibilityLabel="Delivery address" value={form.address} onChangeText={value=>setForm(current=>({...current,address:value}))} editable={!submitting} style={styles.input} multiline /></View>:null}
      <View style={styles.field}><Text style={styles.label}>Order notes (optional)</Text><TextInput accessibilityLabel="Order notes" value={form.notes} onChangeText={value=>setForm(current=>({...current,notes:value}))} editable={!submitting} style={styles.input} multiline /></View>
      <Text style={styles.heading}>Order summary</Text>{lines.map(line=><Text key={line.id} style={styles.body}>{line.quantity} × {line.name} — {money(line.price_cents*line.quantity,line.currency)}</Text>)}
      <Text style={styles.total}>Subtotal: {money(cartSubtotal(lines),lines[0].currency)}</Text>
      <Text style={styles.body}>Payment directly to store. No online payment is collected. The store will confirm payment arrangements and any delivery fee.</Text>
      <Pressable accessibilityRole="button" disabled={submitting} onPress={()=>void placeOrder()} style={[styles.button,submitting&&styles.disabled]}><Text style={styles.buttonText}>{submitting?'Placing order…':'Place order'}</Text></Pressable>
    </View>:null}
    {!!error?<View style={styles.panel}><Text accessibilityRole="alert" style={styles.error}>{error}</Text><Pressable accessibilityRole="button" onPress={onRefresh}><Text style={styles.link}>Refresh products</Text></Pressable></View>:null}
  </View>;
}
const styles=StyleSheet.create({layout:{gap:24},panel:{backgroundColor:'#fff',borderRadius:16,padding:24,gap:16},heading:{fontSize:24,fontWeight:'700',color:'#172b4d'},reference:{fontSize:18,fontWeight:'600',color:'#172b4d'},body:{fontSize:15,color:'#42526e'},total:{fontSize:18,fontWeight:'700',color:'#172b4d'},grid:{flexDirection:'row',flexWrap:'wrap',gap:16},card:{backgroundColor:'#fff',borderRadius:14,overflow:'hidden',minWidth:220},image:{width:'100%',height:180},placeholder:{height:180,alignItems:'center',justifyContent:'center',backgroundColor:'#e9eef3'},placeholderText:{fontSize:48,color:'#8a9bab'},cardBody:{padding:18,gap:9},productName:{fontSize:18,fontWeight:'600',color:'#172b4d'},price:{fontSize:16,fontWeight:'700',color:'#08664c'},button:{backgroundColor:'#08664c',paddingHorizontal:18,paddingVertical:12,borderRadius:9,alignSelf:'flex-start'},buttonText:{color:'#fff',fontWeight:'600'},row:{flexDirection:'row',alignItems:'center',gap:20,flexWrap:'wrap'},link:{color:'#08664c',fontWeight:'600'},cartLine:{flexDirection:'row',alignItems:'center',justifyContent:'space-between',gap:16,borderBottomWidth:1,borderBottomColor:'#e9eef3',paddingBottom:10},cartDetail:{flex:1},field:{gap:7},label:{color:'#42526e',fontWeight:'600'},input:{borderColor:'#cbd5df',borderWidth:1,borderRadius:8,padding:12,color:'#172b4d'},error:{color:'#b42318',fontWeight:'600'},disabled:{opacity:0.5}});
