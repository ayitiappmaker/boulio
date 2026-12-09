import AsyncStorage from '@react-native-async-storage/async-storage';

const STORAGE_KEY = 'boulio.unresolvedTopUpOrderId';
const ORDER_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export async function readUnresolvedTopUpOrderId() {
  const value = await AsyncStorage.getItem(STORAGE_KEY);
  return value && ORDER_ID_PATTERN.test(value) ? value : null;
}

export async function writeUnresolvedTopUpOrderId(orderId: string | null) {
  if (!orderId || !ORDER_ID_PATTERN.test(orderId)) {
    await AsyncStorage.removeItem(STORAGE_KEY);
    return;
  }
  await AsyncStorage.setItem(STORAGE_KEY, orderId);
}
