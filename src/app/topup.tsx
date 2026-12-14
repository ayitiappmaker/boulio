import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AppState,
  KeyboardAvoidingView,
  Keyboard,
  Linking,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  Share,
  StyleSheet,
  Text,
  TextInput,
  View,
  type TextInputProps,
} from 'react-native';
import * as Clipboard from 'expo-clipboard';
import { useFocusEffect, useLocalSearchParams, useRouter } from 'expo-router';
import { SymbolView } from 'expo-symbols';

import { CarrierChoice } from '@/components/CarrierChoice';
import { CompleteProfileForm, type ProfileFormValues } from '@/components/CompleteProfileForm';
import { SenderPhoneField } from '@/components/SenderPhoneField';
import { PrimaryButton } from '@/components/PrimaryButton';
import { SectionCard } from '@/components/SectionCard';
import { TopUpAmountCard } from '@/components/TopUpAmountCard';
import { TransactionReceipt } from '@/components/TransactionReceipt';
import { Colors, Fonts, Layout, Radius, Spacing, Typography } from '@/constants/theme';
import { isProductMappedForDtone } from '@/lib/dtoneMapping';
import { fetchActiveTopUpProducts } from '@/lib/publicData';
import { createSavedRecipient, fetchSavedRecipients, type SavedRecipientRecord } from '@/lib/savedRecipients';
import { t, useLanguage, type LanguageCode } from '@/lib/i18n';
import { getCurrentSession, subscribeToSessionChanges } from '@/lib/auth';
import { isRegisteredCustomerSession, shouldCreateGuestSessionForPayment } from '@/lib/customerSession';
import { ensureAirtimeCustomerSession } from '@/lib/guestSession';
import { normalizeOptionalEmail } from '@/lib/senderEmail';
import { DEFAULT_SENDER_COUNTRY, normalizeSenderPhone, splitSenderPhone, type SenderCountryCode } from '@/lib/senderPhone';
import { createDataRequest } from '@/lib/dataRequests';
import { createPendingTopUpOrder, fetchMyTopUpOrder, fetchMyTopUpOrders, type TopUpOrderRecord } from '@/lib/topupOrders';
import { formatServiceTotal } from '@/lib/paymentFlow';
import { abandonTopUpOrder, createPaymentForTopUpOrder } from '@/lib/payments';
import { readExpoPublicEnv } from '@/lib/expoPublicEnv';
import { useNativePaymentSheet } from '@/lib/nativePaymentSheet';
import { readUnresolvedTopUpOrderId, writeUnresolvedTopUpOrderId } from '@/lib/unresolvedTopUpOrder';
import { canRestartAirtimeDraft } from '@/lib/airtimeDraftRestart';
import {
  beginPaymentAttempt,
  endPaymentAttempt,
  paymentEventProperties,
  resumeUnresolvedTopUpOrder,
  runTopUpPayment,
  type PaymentAttemptPhase,
} from '@/lib/topupPaymentSession';
import { fetchMyProfile, isProfileRequiredError, upsertMyProfile, type ProfileRecord } from '@/lib/profile';
import { getStoredUserMode, subscribeToUserModeChanges } from '@/lib/userMode';
import { getRecipientReceivesLabel } from '@/lib/topupProductDisplay';
import { buildTopUpTransactionReceipt } from '@/lib/transactionReceipt';
import { copyReceiptText, shareReceiptNative, shareReceiptViaWhatsApp } from '@/lib/shareReceipt';
import {
  carrierConfirmationBinding,
  detectHaitiCarrierFromPhone,
  hasUnresolvedCarrierMismatch,
  isCarrierSelectionConfirmed,
  isValidHaitiMobilePhone,
  normalizeHaitiPhoneForDisplay,
  normalizeHaitiPhoneForFulfillment,
  type CarrierConfirmation,
} from '@/lib/carrierDetection';
import type { Session } from '@supabase/supabase-js';
import type { TopUpCarrier, TopUpProduct, UserMode } from '@/lib/types';
import { analyticsCarrier, customerKindFromSession, identifyCustomer, payingRelationship, trackAnalyticsEvent } from '@/lib/analytics';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

type SendStep = 1 | 2 | 3 | 4;
type RequestStep = 1 | 2 | 3 | 4;
type SendProductType = 'airtime' | 'data';
type PendingProfileAction = 'send' | 'request' | null;

const carrierOptions: readonly TopUpCarrier[] = ['Digicel', 'Natcom'];

type AirtimeCopy = {
  pageTitle: string;
  pageSubtitle: string;
  step: string;
  steps: readonly [string, string, string, string];
  serviceTitle: string;
  serviceSubtitle: string;
  airtimeTitle: string;
  airtimeDescription: string;
  dataTitle: string;
  dataDescription: string;
  recipientTitle: string;
  recipientSubtitle: string;
  senderPhoneShort: string;
  recipientPhoneShort: string;
  optionalNames: string;
  unfinishedTitle: string;
  unfinishedDescription: string;
  startAgain: string;
  restartTitle: string;
  restartDescription: string;
  protectedPayment: string;
  restartUnavailable: string;
  phoneLabel: string;
  nameLabel: string;
  namePlaceholder: string;
  savedTitle: string;
  savedSubtitle: string;
  carrierSuggested: string;
  confirmCarrier: string;
  carrierHelp: string;
  carrierChoiceMismatch: string;
  confirmSelectedCarrier: string;
  amountTitle: string;
  bundleTitle: string;
  catalogSubtitle: string;
  searchPlaceholder: string;
  loadingProducts: string;
  catalogUnavailable: string;
  noCheckoutProducts: string;
  noMatchingProducts: string;
  reviewTitle: string;
  reviewSubtitle: string;
  orderType: string;
  orderTypeAirtime: string;
  orderTypeData: string;
  phoneNumber: string;
  recipientName: string;
  carrier: string;
  product: string;
  recipientReceives: string;
  servicePrice: string;
  serviceFee: string;
  serviceTotal: string;
  back: string;
  continue: string;
  continueToPayment: string;
  youPay: string;
  senderSection: string;
  recipientSection: string;
  senderNameLabel: string;
  senderNamePlaceholder: string;
  carrierSection: string;
  securePayment: string;
  selected: string;
  change: string;
  invalidPhone: string;
  productUnavailable: string;
  customerPays: string;
  preparingPayment: string;
  paymentCanceled: string;
  paymentUnsuccessful: string;
  paymentProcessing: string;
  paymentConfirmed: string;
  paymentConfirmedDelivered: string;
  paymentUnavailable: string;
  webPaymentUnavailable: string;
  checkPaymentStatus: string;
};

const airtimeCopy: Record<LanguageCode, AirtimeCopy> = {
  ht: {
    pageTitle: 'Top up Ayiti',
    pageSubtitle: 'Voye kredi telefòn oswa yon pake entènèt sou yon nimewo Ayiti.',
    step: 'Etap',
    steps: ['Chwazi sèvis la', 'Antre nimewo a', 'Chwazi kantite a', 'Verifye epi peye'],
    serviceTitle: 'Kisa ou vle voye?',
    serviceSubtitle: 'Chwazi yon sèvis pou nimewo Ayiti a.',
    airtimeTitle: 'Kredi telefòn',
    airtimeDescription: 'Voye kredi pou apèl ak mesaj.',
    dataTitle: 'Pake entènèt',
    dataDescription: 'Achte yon pake done.',
    recipientTitle: 'Enfòmasyon',
    recipientSubtitle: 'Antre nimewo telefòn yo.',
    senderPhoneShort: 'Nimewo pa w',
    recipientPhoneShort: 'Nimewo moun nan',
    optionalNames: '+ Ajoute non (opsyonèl)',
    unfinishedTitle: 'Ou gen yon tranzaksyon ki poko fini',
    unfinishedDescription: 'Ou vle kontinye kote ou te rete a oswa kòmanse yon lòt?',
    startAgain: 'Kòmanse ankò',
    restartTitle: 'Kòmanse ankò?',
    restartDescription: 'Enfòmasyon ou antre pou tranzaksyon sa a ap efase.',
    protectedPayment: 'Peman tranzaksyon sa a poko rezoud. Verifye estati peman an anvan ou kòmanse yon lòt.',
    restartUnavailable: 'Nou pa ka konfime tranzaksyon sa a ka rekòmanse san danje. Eseye ankò oswa verifye estati peman an.',
    phoneLabel: 'Nimewo telefòn Ayiti',
    nameLabel: 'Non moun nan (opsyonèl)',
    namePlaceholder: 'Egzanp: Manman',
    savedTitle: 'Nimewo ou te sove',
    savedSubtitle: 'Chwazi yon nimewo pou ranpli enfòmasyon yo.',
    carrierSuggested: 'Operatè sijere',
    confirmCarrier: 'Konfime operatè a',
    carrierHelp: 'Nou pa ka jwenn operatè a ak nimewo sa a. Chwazi Digicel oswa Natcom.',
    carrierChoiceMismatch: 'Nimewo a sanble se {{detected}}, men ou chwazi {{selected}}. Verifye operatè a.',
    confirmSelectedCarrier: 'Konfime {{selected}} pou nimewo sa a',
    amountTitle: 'Chwazi kantite a',
    bundleTitle: 'Chwazi kantite a',
    catalogSubtitle: 'Opsyon ki disponib pou',
    searchPlaceholder: 'Chèche pwodwi',
    loadingProducts: 'N ap chaje pwodwi yo...',
    catalogUnavailable: 'Katalòg pwodwi a pa disponib kounye a.',
    noCheckoutProducts: 'Pa gen pwodwi ki pare pou achte kounye a.',
    noMatchingProducts: 'Pa gen pwodwi ki koresponn.',
    reviewTitle: 'Revize epi peye',
    reviewSubtitle: 'Verifye nimewo a, pwodwi a, frè yo ak total la anvan ou peye.',
    orderType: 'Kalite sèvis',
    orderTypeAirtime: 'Kredi telefòn',
    orderTypeData: 'Pake entènèt',
    phoneNumber: 'Nimewo telefòn',
    recipientName: 'Non moun nan',
    carrier: 'Operatè',
    product: 'Pwodwi',
    recipientReceives: 'Moun nan ap resevwa',
    servicePrice: 'Pri sèvis la',
    serviceFee: 'Frè sèvis la',
    serviceTotal: 'Total pou peye',
    back: 'Retounen',
    continue: 'Kontinye',
    continueToPayment: 'Peye kounye a',
    youPay: 'W ap peye',
    senderSection: 'Moun k ap voye a',
    recipientSection: 'Moun k ap resevwa a',
    senderNameLabel: 'Non (opsyonèl)',
    senderNamePlaceholder: 'Antre non ou',
    carrierSection: 'Chwazi operatè a',
    securePayment: 'Peman an sekirize ak Stripe.',
    selected: 'Chwazi',
    change: 'Chanje',
    invalidPhone: 'Antre yon nimewo mobil Ayiti ki valab.',
    productUnavailable: 'Pwodwi sa a poko pare pou peman. Rafrechi epi eseye ankò.',
    customerPays: 'Kliyan an peye',
    preparingPayment: 'N ap prepare peman an.',
    paymentCanceled: 'Peman an anile.',
    paymentUnsuccessful: 'Peman an pa reyisi.',
    paymentProcessing: 'Peman an ap trete. N ap tann konfimasyon. Sa pa vle di kredi a rive.',
    paymentConfirmed: 'Peman an konfime. Livrezon kredi a poko konfime.',
    paymentConfirmedDelivered: 'Peman an konfime. Kredi a rive.',
    paymentUnavailable: 'Peman an pa disponib pou kounye a.',
    webPaymentUnavailable: 'Peman kat la disponib nan aplikasyon Boulio sou iPhone ak Android. Li pa disponib nan navigatè a.',
    checkPaymentStatus: 'Verifye peman an',
  },
  en: {
    pageTitle: 'Top up Haiti',
    pageSubtitle: 'Send phone credit or an internet bundle to a Haitian mobile number.',
    step: 'Step',
    steps: ['Choose service', 'Enter number', 'Choose amount', 'Review and pay'],
    serviceTitle: 'What would you like to send?',
    serviceSubtitle: 'Choose a service for the Haitian mobile number.',
    airtimeTitle: 'Phone credit',
    airtimeDescription: 'Send credit for calls and messages.',
    dataTitle: 'Internet bundle',
    dataDescription: 'Buy a data bundle.',
    recipientTitle: 'Information',
    recipientSubtitle: 'Enter the phone numbers.',
    senderPhoneShort: 'Your number',
    recipientPhoneShort: 'Recipient’s number',
    optionalNames: '+ Add names (optional)',
    unfinishedTitle: 'You have an unfinished transaction',
    unfinishedDescription: 'Would you like to continue where you left off or start again?',
    startAgain: 'Start again',
    restartTitle: 'Start again?',
    restartDescription: 'The information entered for this transaction will be cleared.',
    protectedPayment: 'This payment is not resolved. Check its status before starting another transaction.',
    restartUnavailable: 'We could not confirm a safe restart. Try again or check the payment status.',
    phoneLabel: 'Haiti phone number',
    nameLabel: 'Recipient name (optional)',
    namePlaceholder: 'For example: Mom',
    savedTitle: 'Saved numbers',
    savedSubtitle: 'Choose a number to fill in the details.',
    carrierSuggested: 'Suggested carrier',
    confirmCarrier: 'Confirm carrier',
    carrierHelp: 'We could not detect the carrier. Choose Digicel or Natcom.',
    carrierChoiceMismatch: 'This number looks like {{detected}}, but you chose {{selected}}. Check the carrier.',
    confirmSelectedCarrier: 'Confirm {{selected}} for this number',
    amountTitle: 'Choose an amount',
    bundleTitle: 'Choose an amount',
    catalogSubtitle: 'Available options for',
    searchPlaceholder: 'Search products',
    loadingProducts: 'Loading products...',
    catalogUnavailable: 'The product catalog is unavailable right now.',
    noCheckoutProducts: 'No checkout-ready products are available.',
    noMatchingProducts: 'No matching products found.',
    reviewTitle: 'Review and pay',
    reviewSubtitle: 'Check the number, product, fees, and total before payment.',
    orderType: 'Service type',
    orderTypeAirtime: 'Phone credit',
    orderTypeData: 'Internet bundle',
    phoneNumber: 'Phone number',
    recipientName: 'Recipient name',
    carrier: 'Carrier',
    product: 'Product',
    recipientReceives: 'Recipient receives',
    servicePrice: 'Service price',
    serviceFee: 'Service fee',
    serviceTotal: 'Total to pay',
    back: 'Back',
    continue: 'Continue',
    continueToPayment: 'Pay now',
    youPay: 'You pay',
    senderSection: 'Person sending',
    recipientSection: 'Person receiving',
    senderNameLabel: 'Name (optional)',
    senderNamePlaceholder: 'Enter your name',
    carrierSection: 'Choose the carrier',
    securePayment: 'Payment is secured with Stripe.',
    selected: 'Selected',
    change: 'Change',
    invalidPhone: 'Enter a valid Haitian mobile number.',
    productUnavailable: 'This product is not ready for checkout. Refresh and try again.',
    customerPays: 'Customer pays',
    preparingPayment: 'Preparing payment.',
    paymentCanceled: 'Payment canceled.',
    paymentUnsuccessful: 'Payment unsuccessful.',
    paymentProcessing: 'Payment processing. Waiting for confirmation. This is not a delivery.',
    paymentConfirmed: 'Payment confirmed. Airtime delivery has not been confirmed.',
    paymentConfirmedDelivered: 'Payment confirmed. Airtime has been delivered.',
    paymentUnavailable: 'Payment is temporarily unavailable.',
    webPaymentUnavailable: 'Card payment is available in the Boulio app on iPhone and Android. It is not available in the browser.',
    checkPaymentStatus: 'Check payment status',
  },
  fr: {
    pageTitle: 'Recharger Haïti',
    pageSubtitle: 'Envoyez du crédit ou un forfait internet vers un numéro mobile haïtien.',
    step: 'Étape',
    steps: ['Choisir le service', 'Saisir le numéro', 'Choisir le montant', 'Vérifier et payer'],
    serviceTitle: 'Que souhaitez-vous envoyer ?',
    serviceSubtitle: 'Choisissez un service pour le numéro mobile haïtien.',
    airtimeTitle: 'Crédit téléphonique',
    airtimeDescription: 'Envoyez du crédit pour les appels et les messages.',
    dataTitle: 'Forfait internet',
    dataDescription: 'Achetez un forfait de données.',
    recipientTitle: 'Informations',
    recipientSubtitle: 'Saisissez les numéros de téléphone.',
    senderPhoneShort: 'Votre numéro',
    recipientPhoneShort: 'Numéro du destinataire',
    optionalNames: '+ Ajouter des noms (facultatif)',
    unfinishedTitle: 'Vous avez une transaction inachevée',
    unfinishedDescription: 'Voulez-vous reprendre où vous en étiez ou recommencer?',
    startAgain: 'Recommencer',
    restartTitle: 'Recommencer?',
    restartDescription: 'Les renseignements saisis pour cette transaction seront effacés.',
    protectedPayment: 'Ce paiement n’est pas résolu. Vérifiez son état avant de commencer une autre transaction.',
    restartUnavailable: 'Nous ne pouvons pas confirmer un redémarrage sûr. Réessayez ou vérifiez l’état du paiement.',
    phoneLabel: 'Numéro de téléphone en Haïti',
    nameLabel: 'Nom du destinataire (facultatif)',
    namePlaceholder: 'Par exemple : Maman',
    savedTitle: 'Numéros enregistrés',
    savedSubtitle: 'Choisissez un numéro pour remplir les informations.',
    carrierSuggested: 'Opérateur suggéré',
    confirmCarrier: 'Confirmer l’opérateur',
    carrierHelp: 'Nous n’avons pas détecté l’opérateur. Choisissez Digicel ou Natcom.',
    carrierChoiceMismatch: 'Ce numéro semble être {{detected}}, mais vous avez choisi {{selected}}. Vérifiez l’opérateur.',
    confirmSelectedCarrier: 'Confirmer {{selected}} pour ce numéro',
    amountTitle: 'Choisir le montant',
    bundleTitle: 'Choisir le montant',
    catalogSubtitle: 'Options disponibles pour',
    searchPlaceholder: 'Rechercher des produits',
    loadingProducts: 'Chargement des produits...',
    catalogUnavailable: 'Le catalogue de produits est indisponible pour le moment.',
    noCheckoutProducts: 'Aucun produit prêt à l’achat n’est disponible.',
    noMatchingProducts: 'Aucun produit correspondant.',
    reviewTitle: 'Vérifier et payer',
    reviewSubtitle: 'Vérifiez le numéro, le produit, les frais et le total avant le paiement.',
    orderType: 'Type de service',
    orderTypeAirtime: 'Crédit téléphonique',
    orderTypeData: 'Forfait internet',
    phoneNumber: 'Numéro de téléphone',
    recipientName: 'Nom du destinataire',
    carrier: 'Opérateur',
    product: 'Produit',
    recipientReceives: 'Le destinataire reçoit',
    servicePrice: 'Prix du service',
    serviceFee: 'Frais de service',
    serviceTotal: 'Total à payer',
    back: 'Retour',
    continue: 'Continuer',
    continueToPayment: 'Payer maintenant',
    youPay: 'Vous payez',
    senderSection: 'Personne qui envoie',
    recipientSection: 'Personne qui reçoit',
    senderNameLabel: 'Nom (facultatif)',
    senderNamePlaceholder: 'Entrez votre nom',
    carrierSection: 'Choisir l’opérateur',
    securePayment: 'Le paiement est sécurisé avec Stripe.',
    selected: 'Sélectionné',
    change: 'Modifier',
    invalidPhone: 'Saisissez un numéro mobile haïtien valide.',
    productUnavailable: 'Ce produit n’est pas prêt pour le paiement. Actualisez et réessayez.',
    customerPays: 'Le client paie',
    preparingPayment: 'Préparation du paiement.',
    paymentCanceled: 'Paiement annulé.',
    paymentUnsuccessful: 'Paiement non abouti.',
    paymentProcessing: 'Paiement en cours. Nous attendons la confirmation. Ce n’est pas une livraison.',
    paymentConfirmed: 'Paiement confirmé. La livraison du crédit n’est pas encore confirmée.',
    paymentConfirmedDelivered: 'Paiement confirmé. Le crédit a été livré.',
    paymentUnavailable: 'Le paiement est temporairement indisponible.',
    webPaymentUnavailable: 'Le paiement par carte est disponible dans l’application Boulio sur iPhone et Android. Il n’est pas disponible dans le navigateur.',
    checkPaymentStatus: 'Vérifier le paiement',
  },
  es: {
    pageTitle: 'Recargar Haití',
    pageSubtitle: 'Envía saldo o un paquete de internet a un número móvil haitiano.',
    step: 'Paso',
    steps: ['Elegir servicio', 'Ingresar número', 'Elegir monto', 'Revisar y pagar'],
    serviceTitle: '¿Qué quieres enviar?',
    serviceSubtitle: 'Elige un servicio para el número móvil haitiano.',
    airtimeTitle: 'Saldo telefónico',
    airtimeDescription: 'Envía saldo para llamadas y mensajes.',
    dataTitle: 'Paquete de internet',
    dataDescription: 'Compra un paquete de datos.',
    recipientTitle: 'Información',
    recipientSubtitle: 'Ingresa los números de teléfono.',
    senderPhoneShort: 'Tu número',
    recipientPhoneShort: 'Número del destinatario',
    optionalNames: '+ Agregar nombres (opcional)',
    unfinishedTitle: 'Tienes una transacción sin terminar',
    unfinishedDescription: '¿Quieres continuar donde quedaste o empezar de nuevo?',
    startAgain: 'Empezar de nuevo',
    restartTitle: '¿Empezar de nuevo?',
    restartDescription: 'Se borrará la información ingresada para esta transacción.',
    protectedPayment: 'Este pago no está resuelto. Revisa su estado antes de iniciar otra transacción.',
    restartUnavailable: 'No pudimos confirmar que sea seguro reiniciar. Inténtalo de nuevo o revisa el estado del pago.',
    phoneLabel: 'Número de teléfono de Haití',
    nameLabel: 'Nombre del destinatario (opcional)',
    namePlaceholder: 'Por ejemplo: Mamá',
    savedTitle: 'Números guardados',
    savedSubtitle: 'Elige un número para completar los datos.',
    carrierSuggested: 'Operador sugerido',
    confirmCarrier: 'Confirmar operador',
    carrierHelp: 'No pudimos detectar el operador. Elige Digicel o Natcom.',
    carrierChoiceMismatch: 'Este número parece ser {{detected}}, pero elegiste {{selected}}. Revisa el operador.',
    confirmSelectedCarrier: 'Confirmar {{selected}} para este número',
    amountTitle: 'Elegir el monto',
    bundleTitle: 'Elegir el monto',
    catalogSubtitle: 'Opciones disponibles para',
    searchPlaceholder: 'Buscar productos',
    loadingProducts: 'Cargando productos...',
    catalogUnavailable: 'El catálogo de productos no está disponible ahora.',
    noCheckoutProducts: 'No hay productos listos para comprar.',
    noMatchingProducts: 'No se encontraron productos.',
    reviewTitle: 'Revisar y pagar',
    reviewSubtitle: 'Revisa el número, el producto, los cargos y el total antes de pagar.',
    orderType: 'Tipo de servicio',
    orderTypeAirtime: 'Saldo telefónico',
    orderTypeData: 'Paquete de internet',
    phoneNumber: 'Número de teléfono',
    recipientName: 'Nombre del destinatario',
    carrier: 'Operador',
    product: 'Producto',
    recipientReceives: 'El destinatario recibe',
    servicePrice: 'Precio del servicio',
    serviceFee: 'Cargo por servicio',
    serviceTotal: 'Total a pagar',
    back: 'Atrás',
    continue: 'Continuar',
    continueToPayment: 'Pagar ahora',
    youPay: 'Tú pagas',
    senderSection: 'Persona que envía',
    recipientSection: 'Persona que recibe',
    senderNameLabel: 'Nombre (opcional)',
    senderNamePlaceholder: 'Ingresa tu nombre',
    carrierSection: 'Elegir el operador',
    securePayment: 'El pago está protegido con Stripe.',
    selected: 'Seleccionado',
    change: 'Cambiar',
    invalidPhone: 'Ingresa un número móvil haitiano válido.',
    productUnavailable: 'Este producto no está listo para el pago. Actualiza e inténtalo de nuevo.',
    customerPays: 'El cliente paga',
    preparingPayment: 'Preparando el pago.',
    paymentCanceled: 'Pago cancelado.',
    paymentUnsuccessful: 'Pago no realizado.',
    paymentProcessing: 'Pago en proceso. Estamos esperando la confirmación. Esto no es una entrega.',
    paymentConfirmed: 'Pago confirmado. La entrega del saldo aún no está confirmada.',
    paymentConfirmedDelivered: 'Pago confirmado. El saldo fue entregado.',
    paymentUnavailable: 'El pago no está disponible por ahora.',
    webPaymentUnavailable: 'El pago con tarjeta está disponible en la aplicación Boulio para iPhone y Android. No está disponible en el navegador.',
    checkPaymentStatus: 'Revisar el pago',
  },
  pt: {
    pageTitle: 'Recarregar Haiti',
    pageSubtitle: 'Envie crédito ou um pacote de internet para um número móvel haitiano.',
    step: 'Etapa',
    steps: ['Escolher serviço', 'Digitar número', 'Escolher valor', 'Revisar e pagar'],
    serviceTitle: 'O que você quer enviar?',
    serviceSubtitle: 'Escolha um serviço para o número móvel haitiano.',
    airtimeTitle: 'Crédito telefônico',
    airtimeDescription: 'Envie crédito para chamadas e mensagens.',
    dataTitle: 'Pacote de internet',
    dataDescription: 'Compre um pacote de dados.',
    recipientTitle: 'Informações',
    recipientSubtitle: 'Digite os números de telefone.',
    senderPhoneShort: 'Seu número',
    recipientPhoneShort: 'Número do destinatário',
    optionalNames: '+ Adicionar nomes (opcional)',
    unfinishedTitle: 'Você tem uma transação inacabada',
    unfinishedDescription: 'Deseja continuar de onde parou ou começar de novo?',
    startAgain: 'Começar de novo',
    restartTitle: 'Começar de novo?',
    restartDescription: 'As informações inseridas para esta transação serão apagadas.',
    protectedPayment: 'Este pagamento não foi resolvido. Verifique o status antes de iniciar outra transação.',
    restartUnavailable: 'Não foi possível confirmar um reinício seguro. Tente novamente ou verifique o status do pagamento.',
    phoneLabel: 'Número de telefone do Haiti',
    nameLabel: 'Nome do destinatário (opcional)',
    namePlaceholder: 'Por exemplo: Mãe',
    savedTitle: 'Números salvos',
    savedSubtitle: 'Escolha um número para preencher os dados.',
    carrierSuggested: 'Operadora sugerida',
    confirmCarrier: 'Confirmar operadora',
    carrierHelp: 'Não detectamos a operadora. Escolha Digicel ou Natcom.',
    carrierChoiceMismatch: 'Este número parece ser {{detected}}, mas você escolheu {{selected}}. Confira a operadora.',
    confirmSelectedCarrier: 'Confirmar {{selected}} para este número',
    amountTitle: 'Escolher o valor',
    bundleTitle: 'Escolher o valor',
    catalogSubtitle: 'Opções disponíveis para',
    searchPlaceholder: 'Buscar produtos',
    loadingProducts: 'Carregando produtos...',
    catalogUnavailable: 'O catálogo de produtos está indisponível agora.',
    noCheckoutProducts: 'Não há produtos prontos para compra.',
    noMatchingProducts: 'Nenhum produto correspondente.',
    reviewTitle: 'Revisar e pagar',
    reviewSubtitle: 'Revise o número, o produto, as taxas e o total antes do pagamento.',
    orderType: 'Tipo de serviço',
    orderTypeAirtime: 'Crédito telefônico',
    orderTypeData: 'Pacote de internet',
    phoneNumber: 'Número de telefone',
    recipientName: 'Nome do destinatário',
    carrier: 'Operadora',
    product: 'Produto',
    recipientReceives: 'O destinatário recebe',
    servicePrice: 'Preço do serviço',
    serviceFee: 'Taxa de serviço',
    serviceTotal: 'Total a pagar',
    back: 'Voltar',
    continue: 'Continuar',
    continueToPayment: 'Pagar agora',
    youPay: 'Você paga',
    senderSection: 'Pessoa que envia',
    recipientSection: 'Pessoa que recebe',
    senderNameLabel: 'Nome (opcional)',
    senderNamePlaceholder: 'Digite seu nome',
    carrierSection: 'Escolher a operadora',
    securePayment: 'O pagamento é protegido com Stripe.',
    selected: 'Selecionado',
    change: 'Alterar',
    invalidPhone: 'Digite um número móvel haitiano válido.',
    productUnavailable: 'Este produto não está pronto para pagamento. Atualize e tente novamente.',
    customerPays: 'O cliente paga',
    preparingPayment: 'Preparando o pagamento.',
    paymentCanceled: 'Pagamento cancelado.',
    paymentUnsuccessful: 'Pagamento não concluído.',
    paymentProcessing: 'Pagamento em processamento. Aguardando a confirmação. Isso não é uma entrega.',
    paymentConfirmed: 'Pagamento confirmado. A entrega do crédito ainda não foi confirmada.',
    paymentConfirmedDelivered: 'Pagamento confirmado. O crédito foi entregue.',
    paymentUnavailable: 'O pagamento está temporariamente indisponível.',
    webPaymentUnavailable: 'O pagamento com cartão está disponível no aplicativo Boulio para iPhone e Android. Não está disponível no navegador.',
    checkPaymentStatus: 'Verificar pagamento',
  },
};

const emptyProfileForm: ProfileFormValues = {
  fullName: '',
  phoneNumber: '',
  country: '',
  userMode: 'haiti_user',
};

export default function TopUpScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const params = useLocalSearchParams<{ mode?: string | string[]; recipient?: string | string[] }>();
  const language = useLanguage();
  const copy = airtimeCopy[language];
  const paymentLock = useRef(false);
  const paymentSheet = useNativePaymentSheet();
  const [session, setSession] = useState<Session | null>(null);
  const [products, setProducts] = useState<TopUpProduct[]>([]);
  const [productsLoading, setProductsLoading] = useState(true);
  const [productsLoadFailed, setProductsLoadFailed] = useState(false);
  const [savedRecipients, setSavedRecipients] = useState<SavedRecipientRecord[]>([]);
  const [savedRecipientsLoading, setSavedRecipientsLoading] = useState(false);
  const [savedRecipientsError, setSavedRecipientsError] = useState<string | null>(null);
  const [userMode, setUserMode] = useState<UserMode>(() => getStoredUserMode());
  const [profile, setProfile] = useState<ProfileRecord | null>(null);
  const [profileLoading, setProfileLoading] = useState(false);
  const [profileSaving, setProfileSaving] = useState(false);
  const [profileModalVisible, setProfileModalVisible] = useState(false);
  const [profileMessage, setProfileMessage] = useState<string | null>(null);
  const [profileError, setProfileError] = useState<string | null>(null);
  const [pendingProfileAction, setPendingProfileAction] = useState<PendingProfileAction>(null);
  const [profileForm, setProfileForm] = useState<ProfileFormValues>(emptyProfileForm);

  const [sendStep, setSendStep] = useState<SendStep>(1);
  const [sendCarrier, setSendCarrier] = useState<TopUpCarrier | null>(null);
  const [productSearch, setProductSearch] = useState('');
  const requestedMode = Array.isArray(params.mode) ? params.mode[0] : params.mode;
  const requestedRecipientId = Array.isArray(params.recipient) ? params.recipient[0] : params.recipient;
  const appliedHomeRecipientId = useRef<string | null>(null);
  const [sendProductType, setSendProductType] = useState<SendProductType>(
    requestedMode === 'data' ? 'data' : 'airtime'
  );
  const [sendRecipientName, setSendRecipientName] = useState('');
  const [sendPhoneNumber, setSendPhoneNumber] = useState('');
  const [senderCountryCode, setSenderCountryCode] = useState<SenderCountryCode>(DEFAULT_SENDER_COUNTRY);
  const [senderNationalNumber, setSenderNationalNumber] = useState('');
  const [senderEmail, setSenderEmail] = useState('');
  const [senderDisplayName, setSenderDisplayName] = useState('');
  const [namesExpanded, setNamesExpanded] = useState(false);
  const scrollRef = useRef<ScrollView>(null);
  const [selectedSendProductId, setSelectedSendProductId] = useState<string | null>(null);
  const [sendSelectedRecipientId, setSendSelectedRecipientId] = useState<string | null>(null);
  const [sendSaveRecipient, setSendSaveRecipient] = useState(false);
  const [sendRecipientMessage, setSendRecipientMessage] = useState<string | null>(null);
  const [sendOrder, setSendOrder] = useState<TopUpOrderRecord | null>(null);
  const [sendSubmitting, setSendSubmitting] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);

  const [requestStep, setRequestStep] = useState<RequestStep>(1);
  const [requestCarrier, setRequestCarrier] = useState<TopUpCarrier | null>(null);
  const [requestCarrierManual, setRequestCarrierManual] = useState(false);
  const [requestRecipientName, setRequestRecipientName] = useState('');
  const [requestPhoneNumber, setRequestPhoneNumber] = useState('');
  const [selectedRequestProductId, setSelectedRequestProductId] = useState<string | null>(null);
  const [requestProductSearch, setRequestProductSearch] = useState('');
  const [requestSelectedRecipientId, setRequestSelectedRecipientId] = useState<string | null>(null);
  const [requestSaveRecipient, setRequestSaveRecipient] = useState(false);
  const [requestRecipientMessage, setRequestRecipientMessage] = useState<string | null>(null);
  const [requestLink, setRequestLink] = useState<string | null>(null);
  const [requestBusy, setRequestBusy] = useState(false);
  const [requestError, setRequestError] = useState<string | null>(null);
  const [requestStatus, setRequestStatus] = useState<string | null>(null);
  const [requestEditNote, setRequestEditNote] = useState<string | null>(null);
  const [sendPaymentNotice, setSendPaymentNotice] = useState<string | null>(null);
  const [sendPaymentPhase, setSendPaymentPhase] = useState<PaymentAttemptPhase | null>(null);
  const [paymentDelivered, setPaymentDelivered] = useState(false);
  const [receiptShareMessage, setReceiptShareMessage] = useState<string | null>(null);
  const [receiptShareBusy, setReceiptShareBusy] = useState(false);
  const [sendCarrierManual, setSendCarrierManual] = useState(false);
  const [sendCarrierConfirmation, setSendCarrierConfirmation] = useState<CarrierConfirmation | null>(null);
  const [draftModal, setDraftModal] = useState<'resume' | 'restart' | 'protected' | null>(null);
  const [restartSubmitting, setRestartSubmitting] = useState(false);
  const [restartPaymentProcessing, setRestartPaymentProcessing] = useState(false);
  const restartLock = useRef(false);
  const draftPrompted = useRef(false);
  const focusedOnce = useRef(false);
  const screenFocused = useRef(false);
  const draftReturnState = useRef({ step: sendStep, hasReceipt: false, busy: false });

  const requestModalVisible = requestedMode === 'request';

  useEffect(() => {
    let active = true;

    void fetchActiveTopUpProducts()
      .then((nextProducts) => {
        if (active) {
          setProducts(nextProducts);
          setProductsLoadFailed(false);
        }
      })
      .catch(() => {
        if (active) {
          setProducts([]);
          setProductsLoadFailed(true);
        }
      })
      .finally(() => {
        if (active) {
          setProductsLoading(false);
        }
      });

    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    let active = true;

    if (!session) {
      setSavedRecipients([]);
      setSavedRecipientsError(null);
      setSavedRecipientsLoading(false);
      return undefined;
    }

    setSavedRecipientsLoading(true);
    setSavedRecipientsError(null);

    void fetchSavedRecipients()
      .then((nextRecipients) => {
        if (active) {
          setSavedRecipients(nextRecipients);
          setSavedRecipientsError(null);
        }
      })
      .catch(() => {
        if (active) {
          setSavedRecipients([]);
          setSavedRecipientsError(t('savedRecipientsLoadFailed'));
        }
      })
      .finally(() => {
        if (active) {
          setSavedRecipientsLoading(false);
        }
      });

    return () => {
      active = false;
    };
  }, [session]);

  useEffect(() => {
    let active = true;

    void getCurrentSession()
      .then((nextSession) => {
        if (active) {
          setSession(nextSession);
        }
      })
      .catch(() => {
        if (active) {
          setSession(null);
        }
      });

    const unsubscribe = subscribeToSessionChanges((nextSession) => {
      setSession(nextSession);
    });
    const unsubscribeMode = subscribeToUserModeChanges(setUserMode);

    return () => {
      active = false;
      unsubscribe();
      unsubscribeMode();
    };
  }, []);

  useEffect(() => {
    let active = true;

    if (!session) {
      setProfile(null);
      setProfileLoading(false);
      setProfileModalVisible(false);
      setPendingProfileAction(null);
      setProfileMessage(null);
      setProfileError(null);
      setProfileForm(emptyProfileForm);
      return undefined;
    }

    setProfileLoading(true);

    void fetchMyProfile()
      .then((nextProfile) => {
        if (!active) {
          return;
        }

        setProfile(nextProfile);
        setProfileForm(profileToFormValues(nextProfile));
      })
      .catch(() => {
        if (active) {
          setProfile(null);
          setProfileForm(emptyProfileForm);
        }
      })
      .finally(() => {
        if (active) {
          setProfileLoading(false);
        }
      });

    return () => {
      active = false;
    };
  }, [session]);

  const catalogProducts = useMemo(
    () => products.filter((product) => product.active),
    [products]
  );
  const displaySendProducts = useMemo(() => dedupeAirtimeProducts(catalogProducts), [catalogProducts]);
  const sendPhoneValid = isValidHaitiMobilePhone(sendPhoneNumber);
  const normalizedSenderPhone = normalizeSenderPhone(senderCountryCode, senderNationalNumber);
  const normalizedSenderEmail = normalizeOptionalEmail(senderEmail);
  const senderPhoneValid = Boolean(normalizedSenderPhone);
  const detectedSendCarrier = sendPhoneValid ? detectHaitiCarrierFromPhone(sendPhoneNumber) : null;
  const confirmedSendCarrier = sendCarrierManual ? sendCarrier : (sendCarrier ?? detectedSendCarrier);
  const filteredSendProducts = useMemo(() => {
    const normalizedSearch = productSearch.trim().toLowerCase();

    return displaySendProducts.filter((product) => {
      if (product.productType !== sendProductType || (confirmedSendCarrier && product.carrier !== confirmedSendCarrier)) {
        return false;
      }

      if (!normalizedSearch) {
        return true;
      }

      const searchSpace = [
        product.carrier,
        product.name,
        product.bundleLabel ?? '',
        product.productType === 'airtime' ? 'airtime' : 'internet bundle',
        formatCurrency(product.amountUsd),
        formatCurrency(product.serviceFeeUsd),
        formatCurrency(product.totalUsd),
      ]
        .join(' ')
        .toLowerCase();

      return searchSpace.includes(normalizedSearch);
    });
  }, [confirmedSendCarrier, displaySendProducts, productSearch, sendProductType]);
  const requestBundleProducts = useMemo(
    () => products.filter((product) => product.active && product.productType === 'data'),
    [products]
  );
  const filteredRequestProducts = useMemo(() => {
    const normalizedSearch = requestProductSearch.trim().toLowerCase();

    return requestBundleProducts.filter((product) => {
      if (requestCarrier && product.carrier !== requestCarrier) {
        return false;
      }
      if (!normalizedSearch) {
        return true;
      }

      const searchSpace = [
        product.carrier,
        product.name,
        product.bundleLabel ?? '',
        'internet bundle',
        formatCurrency(product.amountUsd),
        formatCurrency(product.serviceFeeUsd),
        formatCurrency(product.totalUsd),
      ]
        .join(' ')
        .toLowerCase();

      return searchSpace.includes(normalizedSearch);
    });
  }, [requestBundleProducts, requestCarrier, requestProductSearch]);

  const selectedSendProductCandidate =
    products.find((product) => product.id === selectedSendProductId && product.active) ?? null;
  const selectedRequestProduct =
    requestBundleProducts.find((product) => product.id === selectedRequestProductId) ?? null;
  const selectedSendProduct = selectedSendProductCandidate
    ? resolveSelectedTopUpProduct(catalogProducts, selectedSendProductCandidate, confirmedSendCarrier)
    : null;
  const sendCheckoutBlocked = Boolean(selectedSendProduct && !isCheckoutReadyProduct(selectedSendProduct));
  const requestCheckoutBlocked = Boolean(selectedRequestProduct && !isCheckoutReadyProduct(selectedRequestProduct));
  const visibleSendProductsUnavailable =
    filteredSendProducts.length > 0 &&
    filteredSendProducts.every((product) => !isCheckoutReadyProduct(product));
  const carrierMismatch = Boolean(
    selectedSendProduct && confirmedSendCarrier && selectedSendProduct.carrier !== confirmedSendCarrier
  );
  const unresolvedSendCarrierMismatch = hasUnresolvedCarrierMismatch({
    phone: sendPhoneNumber,
    selectedCarrier: confirmedSendCarrier,
    confirmation: sendCarrierConfirmation,
  });
  const sendCarrierConfirmed = isCarrierSelectionConfirmed({
    phone: sendPhoneNumber,
    selectedCarrier: confirmedSendCarrier,
    confirmation: sendCarrierConfirmation,
  });
  const requestPhoneValid = isValidHaitiMobilePhone(requestPhoneNumber);
  const detectedRequestCarrier = requestPhoneValid ? detectHaitiCarrierFromPhone(requestPhoneNumber) : null;
  const sendPhoneError = sendPhoneNumber.trim() && !sendPhoneValid ? copy.invalidPhone : null;
  const requestPhoneError = requestPhoneNumber.trim() && !requestPhoneValid ? t('invalidHaitiMobileNumber') : null;

  const resetSendFlow = () => {
    setSendStep(1);
    setSendCarrier(null);
    setSendCarrierManual(false);
    setSendCarrierConfirmation(null);
    setProductSearch('');
    setSendProductType(requestedMode === 'data' ? 'data' : 'airtime');
    setSendPhoneNumber('');
    setSendRecipientName('');
    setSenderCountryCode(DEFAULT_SENDER_COUNTRY);
    setSenderNationalNumber('');
    setSenderEmail('');
    setSenderDisplayName('');
    setNamesExpanded(false);
    setSendSelectedRecipientId(null);
    setSendSaveRecipient(false);
    setSendRecipientMessage(null);
    setSelectedSendProductId(null);
    setSendPaymentNotice(null);
    setSendPaymentPhase(null);
    setPaymentDelivered(false);
    setSendOrder(null);
    setSendSubmitting(false);
    setSendError(null);
    draftPrompted.current = false;
  };

  const resetRequestFlow = () => {
    setRequestStep(1);
    setRequestCarrier(null);
    setRequestCarrierManual(false);
    setRequestRecipientName('');
    setRequestPhoneNumber('');
    setSelectedRequestProductId(null);
    setRequestProductSearch('');
    setRequestSelectedRecipientId(null);
    setRequestSaveRecipient(false);
    setRequestRecipientMessage(null);
    setRequestLink(null);
    setRequestBusy(false);
    setRequestError(null);
    setRequestStatus(null);
    setRequestEditNote(null);
  };

  const hasCompleteProfile =
    Boolean(profile?.fullName.trim()) &&
    Boolean(profile?.phoneNumber.trim()) &&
    Boolean(profile?.country.trim()) &&
    Boolean(profile?.userMode);

  function profileToFormValues(nextProfile: ProfileRecord | null): ProfileFormValues {
    return {
      fullName: nextProfile?.fullName ?? '',
      phoneNumber: nextProfile?.phoneNumber ?? '',
      country: nextProfile?.country ?? '',
      userMode: nextProfile?.userMode ?? 'haiti_user',
    };
  }

  const promptForProfileCompletion = (nextAction: PendingProfileAction) => {
    setPendingProfileAction(nextAction);
    setProfileMessage(null);
    setProfileError(t('completeProfileToContinue'));
    setProfileForm(profileToFormValues(profile));
    setProfileModalVisible(true);
  };

  const handleProfileSubmit = async () => {
    if (
      !profileForm.fullName.trim() ||
      !profileForm.phoneNumber.trim() ||
      !profileForm.country.trim() ||
      !profileForm.userMode
    ) {
      setProfileError(t('profileRequiredForService'));
      return;
    }

    setProfileSaving(true);
    setProfileError(null);
    setProfileMessage(null);

    try {
      const nextProfile = await upsertMyProfile(profileForm);
      setProfile(nextProfile);
      setProfileForm(profileToFormValues(nextProfile));
      setProfileMessage(t('profileSaved'));
      setProfileModalVisible(false);

      const nextAction = pendingProfileAction;
      setPendingProfileAction(null);

      if (nextAction === 'send') {
        await confirmSendOrder();
      } else if (nextAction === 'request') {
        await createRequest(true);
      }
    } catch (error) {
      setProfileError(error instanceof Error ? error.message : t('profileRequiredForService'));
    } finally {
      setProfileSaving(false);
    }
  };

  const changeSendCarrier = (carrier: TopUpCarrier) => {
    if (!isValidHaitiMobilePhone(sendPhoneNumber)) {
      return;
    }

    if (sendCarrier !== carrier) trackAnalyticsEvent('airtime_carrier_selected', { carrier: analyticsCarrier(carrier) });
    setSendCarrier(carrier);
    setSendCarrierManual(true);
    setSendCarrierConfirmation(null);
    setSendError(null);
  };

  useEffect(() => {
    if (!sendPhoneNumber.trim() || !isValidHaitiMobilePhone(sendPhoneNumber)) {
      setSendCarrier(null);
      setSendCarrierManual(false);
      setSendCarrierConfirmation(null);
      return;
    }

    const detectedCarrier = detectHaitiCarrierFromPhone(sendPhoneNumber);
    if (detectedCarrier && !sendCarrierManual) {
      setSendCarrier(detectedCarrier);
    } else if (!detectedCarrier && !sendCarrierManual) {
      setSendCarrier(null);
    }
  }, [sendCarrierManual, sendPhoneNumber]);

  const changeRequestCarrier = (carrier: TopUpCarrier) => {
    setRequestCarrier(carrier);
    setRequestCarrierManual(true);
    setSelectedRequestProductId(null);
    setRequestSelectedRecipientId(null);
    setRequestError(null);
  };

  useEffect(() => {
    if (!requestPhoneNumber.trim() || !isValidHaitiMobilePhone(requestPhoneNumber)) {
      setRequestCarrier(null);
      setRequestCarrierManual(false);
      return;
    }

    const detectedCarrier = detectHaitiCarrierFromPhone(requestPhoneNumber);
    if (detectedCarrier && !requestCarrierManual) {
      setRequestCarrier(detectedCarrier);
    } else if (!detectedCarrier && !requestCarrierManual) {
      setRequestCarrier(null);
    }
  }, [requestCarrierManual, requestPhoneNumber]);

  const createAnotherRequest = () => {
    resetRequestFlow();
  };

  useEffect(() => {
    if (requestModalVisible) {
      resetRequestFlow();
    }
  }, [requestModalVisible]);

  const selectSendRecipient = (recipient: SavedRecipientRecord) => {
    setSendSelectedRecipientId(recipient.id);
    setSendRecipientName(recipient.name);
    setSendPhoneNumber(recipient.phoneNumber);
    setSendCarrier(recipient.carrier);
    setSendCarrierManual(true);
    setSendCarrierConfirmation(null);
    setSendError(null);
  };

  useEffect(() => {
    if (!requestedRecipientId || appliedHomeRecipientId.current === requestedRecipientId) {
      return;
    }

    const recipient = savedRecipients.find((item) => item.id === requestedRecipientId);
    if (!recipient) {
      return;
    }

    appliedHomeRecipientId.current = requestedRecipientId;
    selectSendRecipient(recipient);
    setSendStep(2);
  }, [requestedRecipientId, savedRecipients]);

  const selectRequestRecipient = (recipient: SavedRecipientRecord) => {
    setRequestSelectedRecipientId(recipient.id);
    setRequestRecipientName(recipient.name);
    setRequestPhoneNumber(recipient.phoneNumber);
    setRequestCarrier(recipient.carrier);
    setSelectedRequestProductId(null);
    setRequestError(null);
    setRequestRecipientMessage(null);
  };

  const maybeSaveRecipient = async (
    recipientName: string,
    phoneNumber: string,
    carrier: TopUpCarrier,
    onMessage: (message: string) => void
  ) => {
    if (!isSignedIn || !phoneNumber.trim()) {
      return;
    }

    try {
      const result = await createSavedRecipient({
        recipientName,
        phoneNumber,
        carrier,
      });

      onMessage(result.created ? t('recipientSaved') : t('recipientAlreadySaved'));
      setSavedRecipients((currentRecipients) => {
        const nextRecipients = currentRecipients.filter((recipient) => recipient.id !== result.recipient.id);
        return [result.recipient, ...nextRecipients];
      });
      setSavedRecipientsError(null);
    } catch {
      onMessage(t('recipientSaveFailed'));
    }
  };

  useEffect(() => {
    if (!session) {
      return undefined;
    }

    let active = true;
    void resumeUnresolvedTopUpOrder({
      readOrderId: readUnresolvedTopUpOrderId,
      fetchOrder: fetchMyTopUpOrder,
      clearOrderId: () => writeUnresolvedTopUpOrderId(null),
    })
      .then((result) => {
        if (!active || !result.order) {
          return;
        }
        setSendOrder(result.order);
        setSendPhoneNumber(result.order.recipientPhone);
        setSendRecipientName(result.order.recipientName ?? '');
        const senderParts = splitSenderPhone(result.order.senderPhone);
        if (senderParts) {
          setSenderCountryCode(senderParts.countryCode);
          setSenderNationalNumber(senderParts.nationalNumber);
        }
        setSenderEmail(result.order.senderEmail ?? '');
        setSelectedSendProductId(result.order.productId);
        setSendCarrier(result.order.carrier);
        setSendCarrierManual(true);
        setSendProductType(result.order.productType);
        setSendStep(4);
        if (result.decision === 'confirmed') {
          setPaymentDelivered(result.order.status === 'completed' || result.order.supplierStatus === 'successful');
          setSendPaymentPhase('confirmed');
        } else if (!paymentLock.current && !draftPrompted.current) {
          draftPrompted.current = true;
          setDraftModal('resume');
        }
      })
      .catch(() => undefined);

    return () => {
      active = false;
    };
  }, [session]);

  const isSignedIn = Boolean(session?.user?.id);
  const isRegisteredCustomer = isRegisteredCustomerSession(session);
  const sendReviewSummary = selectedSendProduct
    ? [
        {
          label: copy.senderSection,
          value: [senderDisplayName.trim(), normalizedSenderPhone || sendOrder?.senderPhone || ''].filter(Boolean).join(' · '),
        },
        {
          label: copy.recipientSection,
          value: [sendRecipientName.trim() || sendOrder?.recipientName || '', formatHaitiPhoneForReview(sendPhoneNumber || sendOrder?.recipientPhone || '')].filter(Boolean).join(' · '),
        },
        { label: copy.carrier, value: confirmedSendCarrier ?? selectedSendProduct.carrier },
        {
          label: copy.orderType,
          value: sendProductType === 'airtime' ? copy.orderTypeAirtime : copy.orderTypeData,
        },
        {
          label: copy.recipientReceives,
          value: getRecipientReceivesLabel(selectedSendProduct),
          prominent: true,
        },
        { label: copy.youPay, value: formatServiceTotal(selectedSendProduct.totalUsd), strong: true },
      ].filter((row) => row.value)
    : [];
  const paymentNotice = paymentPhaseMessage(sendPaymentPhase, paymentDelivered, copy) ?? sendPaymentNotice;
  const confirmedReceipt =
    sendPaymentPhase === 'confirmed' && sendOrder
      ? buildTopUpTransactionReceipt(sendOrder, {
          airtimeLabel: selectedSendProduct
            ? getRecipientReceivesLabel(selectedSendProduct)
            : sendOrder.productName,
        })
      : null;
  // Receipt requires server paymentStatus paid/refunded — local phase alone is not enough.

  draftReturnState.current = {
    step: sendStep,
    hasReceipt: Boolean(confirmedReceipt),
    busy: paymentLock.current || sendSubmitting || requestModalVisible,
  };
  const promptForUnfinishedDraft = useCallback(() => {
    const state = draftReturnState.current;
    if (screenFocused.current && state.step > 1 && !state.hasReceipt && !state.busy && !draftPrompted.current) {
      draftPrompted.current = true;
      setDraftModal('resume');
    }
  }, []);

  useFocusEffect(useCallback(() => {
    screenFocused.current = true;
    if (focusedOnce.current) promptForUnfinishedDraft();
    focusedOnce.current = true;
    return () => { screenFocused.current = false; };
  }, [promptForUnfinishedDraft]));

  useEffect(() => {
    const listener = AppState.addEventListener('change', (state) => {
      if (state === 'active') promptForUnfinishedDraft();
    });
    return () => listener.remove();
  }, [promptForUnfinishedDraft]);

  const requestDraftRestart = () => {
    setDraftModal('restart');
  };

  const confirmDraftRestart = async () => {
    if (restartLock.current) return;
    restartLock.current = true;
    setRestartSubmitting(true);
    setRestartPaymentProcessing(false);
    try {
      // A stored order may already have a Stripe intent, even when its visible status is unpaid.
      const storedOrderId = await readUnresolvedTopUpOrderId();
      const formOnly = canRestartAirtimeDraft({
        order: sendOrder,
        storedOrderId,
        paymentInFlight: paymentLock.current,
        submitting: sendSubmitting,
      });
      if (!formOnly && (paymentLock.current || sendSubmitting || !(sendOrder?.id || storedOrderId) ||
          (sendOrder && storedOrderId && sendOrder.id !== storedOrderId))) {
        setDraftModal('protected');
        return;
      }
      if (!formOnly) {
        const result = await abandonTopUpOrder(sendOrder?.id ?? storedOrderId!);
        if (result === 'payment_confirmed') {
          setDraftModal(null);
          await refreshPaymentStatus();
          return;
        }
        if (result !== 'abandoned') {
          setRestartPaymentProcessing(result === 'processing');
          setDraftModal('protected');
          return;
        }
        await writeUnresolvedTopUpOrderId(null);
      }
      resetSendFlow();
      setDraftModal(null);
    } catch {
      setDraftModal('protected');
    } finally {
      restartLock.current = false;
      setRestartSubmitting(false);
    }
  };

  const requestReviewSummary = selectedRequestProduct
    ? [
        { label: t('product'), value: selectedRequestProduct.name },
        { label: t('recipientReceives'), value: getRecipientReceivesLabel(selectedRequestProduct) },
        { label: t('carrier'), value: requestCarrier ?? selectedRequestProduct.carrier },
        { label: t('phoneNumber'), value: requestPhoneNumber },
        { label: t('servicePrice'), value: formatServiceTotal(selectedRequestProduct.amountUsd) },
        { label: t('serviceFee'), value: formatServiceTotal(selectedRequestProduct.serviceFeeUsd) },
        { label: t('serviceTotal'), value: formatServiceTotal(selectedRequestProduct.totalUsd), strong: true },
      ]
    : [];

  const requestStepLabel = requestStep === 4 ? 'SHARE' : ['RECIPIENT', 'PRODUCT', 'REVIEW'][requestStep - 1];

  const orderFailureMessage = (code: string) => {
    if (code.includes('UNPAID_ORDER_LIMIT')) {
      return t('unpaidOrderLimit');
    }
    if (code.includes('SENDER_PHONE_INVALID') || code.includes('invalidSenderPhone')) {
      return t('invalidSenderPhone');
    }
    if (code.includes('SENDER_EMAIL_INVALID')) {
      return t('invalidSenderEmail');
    }
    if (code.includes('EMAIL_NOT_CONFIRMED')) {
      return t('guestEmailNotConfirmed');
    }
    if (code.includes('CARRIER_MISMATCH_UNCONFIRMED')) {
      return t('productCarrierMismatch', {
        productCarrier: selectedSendProduct?.carrier ?? '',
        detectedCarrier: detectHaitiCarrierFromPhone(sendPhoneNumber) ?? '',
      });
    }
    if (code.includes('GUEST_SESSION_UNAVAILABLE')) {
      return copy.paymentUnavailable;
    }
    return code || copy.paymentUnsuccessful;
  };

  const confirmSendOrder = async () => {
    if (!selectedSendProduct || !isCheckoutReadyProduct(selectedSendProduct)) {
      setSendError(copy.productUnavailable);
      return;
    }

    if (!normalizedSenderPhone) {
      setSendError(t('invalidSenderPhone'));
      return;
    }

    const checkoutSenderEmail = normalizedSenderEmail.ok ? normalizedSenderEmail.email : null;

    const normalizedPhone = normalizeHaitiPhoneForFulfillment(sendPhoneNumber);
    if (!normalizedPhone) {
      setSendError(t('invalidHaitiMobileNumber'));
      return;
    }

    const effectiveCarrier = confirmedSendCarrier;
    if (!effectiveCarrier) {
      setSendError(t('confirmCarrier'));
      return;
    }

    if (
      !isCarrierSelectionConfirmed({
        phone: sendPhoneNumber,
        selectedCarrier: effectiveCarrier,
        confirmation: sendCarrierConfirmation,
      })
    ) {
      setSendError(t('confirmCarrier'));
      return;
    }

    const carrierConfirmed =
      detectHaitiCarrierFromPhone(sendPhoneNumber) !== null &&
      detectHaitiCarrierFromPhone(sendPhoneNumber) !== effectiveCarrier;
    if (
      hasUnresolvedCarrierMismatch({
        phone: sendPhoneNumber,
        selectedCarrier: effectiveCarrier,
        confirmation: sendCarrierConfirmation,
      })
    ) {
      setSendError(
        t('productCarrierMismatch', {
          productCarrier: selectedSendProduct.carrier,
          detectedCarrier: detectHaitiCarrierFromPhone(sendPhoneNumber) ?? effectiveCarrier,
        })
      );
      return;
    }

    if (selectedSendProduct.carrier !== effectiveCarrier) {
      setSendError(
        t('productCarrierMismatch', {
          productCarrier: selectedSendProduct.carrier,
          detectedCarrier: effectiveCarrier,
        })
      );
      return;
    }

    if (!shouldCreateGuestSessionForPayment(Platform.OS)) {
      setSendError(null);
      setSendPaymentPhase('web_unavailable');
      return;
    }

    if (sendPaymentPhase === 'confirmed' || !beginPaymentAttempt(paymentLock)) {
      return;
    }

    setSendSubmitting(true);
    setSendError(null);
    setSendPaymentNotice(null);
    setSendPaymentPhase('preparing');

    try {
      const customerSession = await ensureAirtimeCustomerSession();
      setSession(customerSession);
      const customerKind = customerKindFromSession(customerSession.user.is_anonymous);
      identifyCustomer({ userId: customerSession.user.id, customerKind });
      const purchase = {
        productId: selectedSendProduct.id,
        recipientPhone: normalizedPhone,
        senderPhone: normalizedSenderPhone,
        senderEmail: checkoutSenderEmail,
      };
      // Returning from PaymentSheet is not a new draft-return session.
      draftPrompted.current = true;
      const result = await runTopUpPayment({
        platform: Platform.OS === 'ios' || Platform.OS === 'android' ? Platform.OS : 'web',
        publishableKey: readExpoPublicEnv('EXPO_PUBLIC_STRIPE_PUBLISHABLE_KEY'),
        purchase,
        existingOrder: sendOrder,
        inFlight: false,
        createOrder: () =>
          createPendingTopUpOrder({
            productId: selectedSendProduct.id,
            recipientPhone: normalizedPhone,
            recipientName: sendRecipientName.trim() || null,
            senderPhone: normalizedSenderPhone,
            senderEmail: checkoutSenderEmail,
            carrierConfirmed,
          }),
        requestPayment: async (orderId) => {
          const payment = await createPaymentForTopUpOrder(orderId);
          if (payment.status === 'payment_intent_ready' && payment.clientSecret) {
            return { status: 'payment_intent_ready', clientSecret: payment.clientSecret };
          }
          if (payment.status === 'already_paid') {
            return { status: 'already_paid' };
          }
          if (
            payment.status === 'not_implemented' ||
            payment.code === 'PAYMENT_NOT_ENABLED' ||
            payment.code === 'PAYMENT_UNAVAILABLE' ||
            payment.code === 'PAYMENT_NOT_RECORDED'
          ) {
            return { status: 'unavailable' };
          }
          return { status: 'error' };
        },
        initPaymentSheet: paymentSheet.initPaymentSheet,
        presentPaymentSheet: paymentSheet.presentPaymentSheet,
        refreshOrder: async (orderId) => {
          const latest = await fetchMyTopUpOrder(orderId);
          if (!latest) {
            throw new Error('The order could not be refreshed.');
          }
          return latest;
        },
        rememberOrderId: writeUnresolvedTopUpOrderId,
        wait: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
      });

      if (result.order) {
        setSendOrder(result.order);
      }
      setSendPaymentPhase(result.phase);
      setPaymentDelivered(result.delivered);
      if (result.failureMessage) {
        setSendError(orderFailureMessage(result.failureMessage));
      }
      if (result.createdOrder) {
        trackAnalyticsEvent('checkout_started', {
          target_type: 'topup_order',
          carrier: analyticsCarrier(selectedSendProduct.carrier),
          price_usd: selectedSendProduct.totalUsd,
          customer_kind: customerKind,
        });
      }
      if (
        result.phase === 'canceled' ||
        result.phase === 'unsuccessful' ||
        result.phase === 'processing' ||
        result.phase === 'confirmed' ||
        result.phase === 'unavailable' ||
        result.phase === 'web_unavailable'
      ) {
        const paidOrders =
          result.phase === 'confirmed' ? await fetchMyTopUpOrders().catch(() => []) : [];
        const paidCount = paidOrders.filter(
          (order) =>
            order.paymentStatus === 'paid' ||
            order.status === 'paid' ||
            order.status === 'processing' ||
            order.status === 'completed'
        ).length;
        trackAnalyticsEvent(
          'payment_sheet_result',
          paymentEventProperties({
            phase: result.phase,
            priceUsd: result.order?.totalUsd ?? selectedSendProduct.totalUsd,
            customerKind,
            payingRelationship: result.phase === 'confirmed' ? payingRelationship(paidCount) : undefined,
          })
        );
      }
      if (sendSaveRecipient && result.phase !== 'web_unavailable') {
        await maybeSaveRecipient(
          sendRecipientName.trim(),
          normalizedPhone,
          selectedSendProduct.carrier,
          setSendRecipientMessage
        );
      }
    } catch (error) {
      const code = error instanceof Error ? error.message : '';
      setSendError(orderFailureMessage(code));
      setSendPaymentPhase('unsuccessful');
    } finally {
      endPaymentAttempt(paymentLock);
      setSendSubmitting(false);
    }
  };

  const refreshPaymentStatus = async () => {
    if (!sendOrder || !beginPaymentAttempt(paymentLock)) {
      return;
    }

    setSendSubmitting(true);
    setSendPaymentPhase('preparing');
    try {
      const latest = await fetchMyTopUpOrder(sendOrder.id);
      if (
        latest &&
        (latest.paymentStatus === 'paid' ||
          latest.status === 'paid' ||
          latest.status === 'processing' ||
          latest.status === 'completed')
      ) {
        setSendOrder(latest);
        setPaymentDelivered(latest.status === 'completed' || latest.supplierStatus === 'successful');
        setSendPaymentPhase('confirmed');
        await writeUnresolvedTopUpOrderId(null);
        return;
      }
      if (latest) {
        setSendOrder(latest);
      }
      setSendPaymentPhase('processing');
    } catch {
      setSendPaymentPhase('unavailable');
    } finally {
      endPaymentAttempt(paymentLock);
      setSendSubmitting(false);
    }
  };

  const createRequest = async (skipProfileCheck = false) => {
    if (!selectedRequestProduct || !isCheckoutReadyProduct(selectedRequestProduct)) {
      setRequestError(selectedRequestProduct ? copy.productUnavailable : t('chooseAProductBeforeContinuing'));
      return;
    }

    if (!isRegisteredCustomer) {
      setRequestError(t('signInRequiredBeforeRequestLink'));
      return;
    }

    const normalizedPhone = normalizeHaitiPhoneForFulfillment(requestPhoneNumber);
    if (!normalizedPhone) {
      setRequestError(t('invalidHaitiMobileNumber'));
      return;
    }

    if (!requestCarrier || selectedRequestProduct.carrier !== requestCarrier) {
      setRequestError(t('confirmCarrier'));
      return;
    }

    if (!skipProfileCheck && !hasCompleteProfile) {
      promptForProfileCompletion('request');
      return;
    }

    setRequestBusy(true);
    setRequestError(null);
    setRequestStatus(null);

    try {
      const nextRequest = await createDataRequest({
        productId: selectedRequestProduct.id,
        recipientPhone: normalizedPhone,
      });

      setRequestLink(`https://boulio.app/request/${nextRequest.requestCode}`);
      setRequestStep(4);
      setRequestStatus(t('requestLinkCreatedSuccessfully'));
      setRequestRecipientMessage(null);
      trackAnalyticsEvent('request_created', {
        carrier: analyticsCarrier(nextRequest.carrier),
        price_usd: nextRequest.totalUsd,
      });

      if (requestSaveRecipient) {
        await maybeSaveRecipient(
          requestRecipientName.trim(),
          normalizedPhone,
          requestCarrier,
          setRequestRecipientMessage
        );
      }
    } catch (error) {
      if (isProfileRequiredError(error)) {
        promptForProfileCompletion('request');
        return;
      }
      setRequestError(error instanceof Error ? error.message : t('requestCouldNotBeLoaded'));
    } finally {
      setRequestBusy(false);
    }
  };

  const getRequestShareMessage = () => `Can you help me buy data for this number?\nPay securely here: ${requestLink ?? ''}`;

  const handleShare = async () => {
    if (!requestLink) return;

    try {
      const result = await Share.share({ message: getRequestShareMessage(), url: requestLink });
      if (result.action === Share.sharedAction) {
        trackAnalyticsEvent('request_shared', { method: 'native_share' });
      }
    } catch {
      setRequestStatus('Sharing is unavailable right now.');
    }
  };

  const handleWhatsAppShare = async () => {
    if (!requestLink) return;

    const whatsappUrl = `whatsapp://send?text=${encodeURIComponent(getRequestShareMessage())}`;
    try {
      if (await Linking.canOpenURL(whatsappUrl)) {
        await Linking.openURL(whatsappUrl);
        trackAnalyticsEvent('request_shared', { method: 'whatsapp' });
      } else {
        await handleShare();
      }
    } catch {
      await handleShare();
    }
  };

  const handleCopyLink = async () => {
    if (!requestLink) {
      return;
    }

    try {
      await Clipboard.setStringAsync(requestLink);
      trackAnalyticsEvent('request_shared', { method: 'copy_link' });
      setRequestStatus(t('copyLinkSuccess'));
    } catch {
      setRequestStatus(t('copyLinkUnavailable'));
    }
  };

  const handleReceiptWhatsApp = async () => {
    if (!confirmedReceipt) {
      return;
    }
    setReceiptShareBusy(true);
    setReceiptShareMessage(null);
    try {
      await shareReceiptViaWhatsApp(confirmedReceipt, language);
    } catch {
      setReceiptShareMessage(t('receiptShareFailed'));
    } finally {
      setReceiptShareBusy(false);
    }
  };

  const handleReceiptNativeShare = async () => {
    if (!confirmedReceipt) {
      return;
    }
    setReceiptShareBusy(true);
    setReceiptShareMessage(null);
    try {
      await shareReceiptNative(confirmedReceipt, language);
    } catch {
      setReceiptShareMessage(t('receiptShareFailed'));
    } finally {
      setReceiptShareBusy(false);
    }
  };

  const handleReceiptCopy = async () => {
    if (!confirmedReceipt) {
      return;
    }
    setReceiptShareBusy(true);
    try {
      await copyReceiptText(confirmedReceipt, language);
      setReceiptShareMessage(t('receiptCopied'));
    } catch {
      setReceiptShareMessage(t('receiptShareFailed'));
    } finally {
      setReceiptShareBusy(false);
    }
  };

  const handleReceiptDone = () => {
    void writeUnresolvedTopUpOrderId(null);
    setSendPaymentPhase(null);
    setPaymentDelivered(false);
    setSendOrder(null);
    setReceiptShareMessage(null);
    setSendStep(1);
    router.replace('/');
  };

  const scrollFocusedInput: NonNullable<TextInputProps['onFocus']> = (event) => {
    if (Platform.OS === 'web') return;
    const target = event.nativeEvent.target;
    requestAnimationFrame(() => scrollRef.current?.scrollResponderScrollNativeHandleToKeyboard(target, 20, true));
  };

  useEffect(() => {
    if (Platform.OS === 'web') return;
    const subscription = Keyboard.addListener('keyboardDidShow', () => {
      const input = TextInput.State.currentlyFocusedInput();
      if (input) scrollRef.current?.scrollResponderScrollNativeHandleToKeyboard(input, 20, true);
    });
    return () => subscription.remove();
  }, []);

  return (
    <>
      <Modal visible={draftModal !== null} transparent animationType="fade" onRequestClose={() => { if (!restartSubmitting) setDraftModal(null); }}>
        <View style={styles.modalOverlay}>
          <View style={styles.draftModalCard}>
            <SymbolView
              name={{ ios: 'clock.arrow.circlepath', android: 'history', web: 'history' }}
              size={32}
              tintColor={Colors.light.primary}
              style={styles.draftModalIcon}
            />
            <Text accessibilityRole="header" style={styles.modalTitle}>
              {draftModal === 'resume' ? copy.unfinishedTitle : copy.restartTitle}
            </Text>
            <Text style={styles.modalSubtitle}>
              {draftModal === 'resume'
                ? copy.unfinishedDescription
                : draftModal === 'protected'
                  ? restartPaymentProcessing ? copy.paymentProcessing : copy.restartUnavailable
                  : copy.restartDescription}
            </Text>
            <View style={styles.draftModalActions}>
              {draftModal === 'resume' ? (
                <>
                  <PrimaryButton label={copy.continue} onPress={() => setDraftModal(null)} />
                  <PrimaryButton label={copy.startAgain} onPress={requestDraftRestart} variant="secondary" />
                </>
              ) : draftModal === 'restart' ? (
                <>
                  <PrimaryButton label={copy.startAgain} onPress={() => void confirmDraftRestart()} disabled={restartSubmitting} />
                  <PrimaryButton label={t('cancel')} onPress={() => setDraftModal(null)} variant="secondary" disabled={restartSubmitting} />
                </>
              ) : (
                <>
                  <PrimaryButton label={copy.continue} onPress={() => { setDraftModal(null); void refreshPaymentStatus(); }} />
                  <PrimaryButton label={copy.startAgain} onPress={requestDraftRestart} variant="secondary" />
                </>
              )}
            </View>
          </View>
        </View>
      </Modal>
      <Modal visible={profileModalVisible} transparent animationType="fade" onRequestClose={() => setProfileModalVisible(false)}>
        <View style={styles.modalOverlay}>
          <View style={styles.modalCard}>
            <Text style={styles.modalTitle}>{t('completeProfile')}</Text>
            <Text style={styles.modalSubtitle}>{t('completeProfileToContinue')}</Text>
            {profileLoading ? <Text style={styles.modalHelper}>{t('loadingProfile')}</Text> : null}
            {profileError ? <Text style={styles.modalError}>{profileError}</Text> : null}
            {profileMessage ? <Text style={styles.modalSuccess}>{profileMessage}</Text> : null}
            <CompleteProfileForm
              values={profileForm}
              onChange={(patch) => setProfileForm((current) => ({ ...current, ...patch }))}
              onSave={handleProfileSubmit}
              saving={profileSaving}
              submitLabel={t('saveProfile')}
              helper={t('profileRequiredForService')}
            />
            <Pressable onPress={() => setProfileModalVisible(false)} style={styles.modalCancelButton}>
              <Text style={styles.modalCancelText}>{t('cancel')}</Text>
            </Pressable>
          </View>
        </View>
      </Modal>
      <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : 'height'} style={styles.checkoutAvoider}>
      <ScrollView
        ref={scrollRef}
        contentContainerStyle={[styles.container, sendStep === 2 && styles.compactContainer]}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}>
        <View style={[styles.content, sendStep === 2 && styles.compactContent]}>
          <View style={styles.hero}>
            <Text accessibilityRole="header" style={styles.title}>{t('topup')}</Text>
          </View>

          <View style={styles.flowStack}>
            {!confirmedReceipt && sendStep > 1 ? (
              <View style={styles.draftStepRow}>
                {sendStep === 2 ? null : (
                  <View style={styles.draftProgress}>
                    <ProgressIndicator step={sendStep} labels={copy.steps} stepLabel={copy.step} />
                  </View>
                )}
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={copy.startAgain}
                  onPress={requestDraftRestart}
                  style={styles.restartAction}>
                  <SymbolView name={{ ios: 'arrow.counterclockwise', android: 'restart_alt', web: 'restart_alt' }} size={19} tintColor={Colors.light.primary} />
                  <Text style={styles.restartActionText}>{copy.startAgain}</Text>
                </Pressable>
              </View>
            ) : !confirmedReceipt ? (
              <ProgressIndicator step={sendStep} labels={copy.steps} stepLabel={copy.step} />
            ) : null}

            {sendStep === 1 ? (
              <SectionCard title={copy.serviceTitle} subtitle={copy.serviceSubtitle}>
                <View style={styles.serviceGrid}>
                  <ServiceChoice
                    title={copy.airtimeTitle}
                    description={copy.airtimeDescription}
                    icon={{ ios: 'iphone', android: 'smartphone', web: 'smartphone' }}
                    selected={sendProductType === 'airtime'}
                    onPress={() => {
                      if (sendProductType !== 'airtime') {
                        setSelectedSendProductId(null);
                        setProductSearch('');
                      }
                      setSendProductType('airtime');
                    }}
                  />
                  <ServiceChoice
                    title={copy.dataTitle}
                    description={copy.dataDescription}
                    icon={{ ios: 'wifi', android: 'wifi', web: 'wifi' }}
                    selected={sendProductType === 'data'}
                    onPress={() => {
                      if (sendProductType !== 'data') {
                        setSelectedSendProductId(null);
                        setProductSearch('');
                      }
                      setSendProductType('data');
                    }}
                  />
                </View>
                <View style={styles.actionStack}>
                  <PrimaryButton label={copy.continue} onPress={() => setSendStep(2)} />
                  <PrimaryButton label={copy.back} onPress={() => router.back()} variant="secondary" />
                </View>
              </SectionCard>
            ) : null}

            {sendStep === 2 ? (
              <SectionCard>
                <View style={styles.stepTwoStack}>
                  <Text style={styles.subtitle}>{copy.recipientSubtitle}</Text>
                  <SenderPhoneField
                    language={language}
                    label={copy.senderPhoneShort}
                    countryCode={senderCountryCode}
                    nationalNumber={senderNationalNumber}
                    onCountryChange={(value) => {
                      setSenderCountryCode(value);
                      setSendError(null);
                    }}
                    onNationalNumberChange={(value) => {
                      setSenderNationalNumber(value);
                      setSendError(null);
                      setSendPaymentNotice(null);
                    }}
                    onFocus={scrollFocusedInput}
                    error={senderNationalNumber.trim() && !senderPhoneValid ? t('invalidSenderPhone') : null}
                  />
                  <View style={styles.inputGroup}>
                    <Text style={styles.inputLabel}>{copy.recipientPhoneShort}</Text>
                    <View style={styles.phoneRow}>
                      <View style={styles.haitiPrefix}>
                        <Text style={styles.haitiPrefixText}>+509</Text>
                      </View>
                      <TextInput
                        accessibilityLabel={copy.recipientPhoneShort}
                        value={haitiNationalDigits(sendPhoneNumber)}
                        onChangeText={(value) => {
                          setSendPhoneNumber(withHaitiPrefix(value));
                          setSendSelectedRecipientId(null);
                          setSendCarrierConfirmation(null);
                          setSendError(null);
                          setSendPaymentNotice(null);
                        }}
                        placeholder="34 12 34 56"
                        placeholderTextColor={Colors.light.muted}
                        keyboardType="phone-pad"
                        textContentType="telephoneNumber"
                        onFocus={scrollFocusedInput}
                        style={styles.phoneInput}
                      />
                    </View>
                    {sendPhoneError ? <Text accessibilityRole="alert" style={styles.errorText}>{sendPhoneError}</Text> : null}
                  </View>
                  <Text style={styles.groupTitle}>{copy.carrierSection}</Text>
                  <CarrierChoice value={sendCarrier} options={carrierOptions} onChange={changeSendCarrier} />
                  {sendPhoneNumber.trim() && !detectedSendCarrier ? (
                    <Text style={styles.noteText}>{copy.carrierHelp}</Text>
                  ) : null}
                  {confirmedSendCarrier && detectedSendCarrier && confirmedSendCarrier !== detectedSendCarrier ? (
                    <Text accessibilityRole="alert" style={styles.warningText}>
                      {copy.carrierChoiceMismatch
                        .replace('{{detected}}', detectedSendCarrier)
                        .replace('{{selected}}', confirmedSendCarrier)}
                    </Text>
                  ) : null}
                  {confirmedSendCarrier && !sendCarrierConfirmed ? (
                    <View style={styles.carrierConfirmInline}>
                      <Text style={styles.carrierConfirmHint}>{copy.confirmCarrier}</Text>
                      <Pressable
                        accessibilityRole="button"
                        accessibilityLabel={copy.confirmSelectedCarrier.replace('{{selected}}', confirmedSendCarrier)}
                        onPress={() => {
                          setSendCarrierConfirmation(
                            carrierConfirmationBinding(sendPhoneNumber, confirmedSendCarrier)
                          );
                        }}
                        style={styles.carrierConfirmButton}>
                        <Text style={styles.carrierChangeText}>{confirmedSendCarrier} ✓</Text>
                      </Pressable>
                    </View>
                  ) : null}
                  {sendCarrierConfirmed &&
                  (!detectedSendCarrier || confirmedSendCarrier !== detectedSendCarrier) ? (
                    <Text style={styles.carrierConfirmedNote}>
                      {`${copy.confirmCarrier}: ${confirmedSendCarrier}`}
                    </Text>
                  ) : null}
                  <Pressable
                    accessibilityRole="button"
                    accessibilityState={{ expanded: namesExpanded }}
                    onPress={() => setNamesExpanded((current) => !current)}
                    style={styles.optionalNamesToggle}>
                    <Text style={styles.optionalNamesText}>
                      {namesExpanded ? copy.optionalNames.replace('+', '−') : copy.optionalNames}
                    </Text>
                  </Pressable>
                  {namesExpanded ? (
                    <View style={styles.optionalNamesFields}>
                      <View style={styles.inputGroup}>
                        <Text style={styles.inputLabel}>{copy.senderNameLabel}</Text>
                        <TextInput
                          accessibilityLabel={copy.senderNameLabel}
                          value={senderDisplayName}
                          onChangeText={setSenderDisplayName}
                          onFocus={scrollFocusedInput}
                          placeholder={copy.senderNamePlaceholder}
                          placeholderTextColor={Colors.light.muted}
                          autoCapitalize="words"
                          style={styles.input}
                        />
                      </View>
                      <View style={styles.inputGroup}>
                        <Text style={styles.inputLabel}>{copy.nameLabel}</Text>
                        <TextInput
                          accessibilityLabel={copy.nameLabel}
                          value={sendRecipientName}
                          onChangeText={setSendRecipientName}
                          onFocus={scrollFocusedInput}
                          placeholder={copy.namePlaceholder}
                          placeholderTextColor={Colors.light.muted}
                          autoCapitalize="words"
                          style={styles.input}
                        />
                      </View>
                    </View>
                  ) : null}
                  {isSignedIn && sendRecipientName.trim() && sendPhoneValid && confirmedSendCarrier ? (
                    <RecipientSaveToggle
                      checked={sendSaveRecipient}
                      label={t('saveThisRecipient')}
                      onToggle={() => setSendSaveRecipient((current) => !current)}
                    />
                  ) : null}
                  {sendRecipientMessage ? <Text style={styles.noteText}>{sendRecipientMessage}</Text> : null}
                  <View style={[styles.actionStack, styles.stepTwoActions]}>
                    <PrimaryButton
                      label={copy.continue}
                      onPress={() => {
                        void (async () => {
                          if (confirmedSendCarrier) {
                            trackAnalyticsEvent('recipient_phone_valid', {
                              flow: sendProductType === 'airtime' ? 'phone_credit' : 'data_bundle',
                              carrier: analyticsCarrier(confirmedSendCarrier),
                            });
                          }
                          if (sendSaveRecipient && confirmedSendCarrier) {
                            await maybeSaveRecipient(
                              sendRecipientName.trim(),
                              sendPhoneNumber,
                              confirmedSendCarrier,
                              setSendRecipientMessage
                            );
                          }
                          setSendStep(3);
                        })();
                      }}
                      disabled={!senderPhoneValid || !sendPhoneValid || !confirmedSendCarrier || !sendCarrierConfirmed || unresolvedSendCarrierMismatch}
                    />
                    <PrimaryButton label={copy.back} onPress={() => setSendStep(1)} variant="secondary" />
                  </View>
                  {isSignedIn && (savedRecipientsLoading || savedRecipients.length > 0 || savedRecipientsError) ? (
                    <SavedRecipientsPicker
                      title={copy.savedTitle}
                      subtitle={copy.savedSubtitle}
                      recipients={savedRecipients}
                      loading={savedRecipientsLoading}
                      error={savedRecipientsError}
                      selectedRecipientId={sendSelectedRecipientId}
                      onSelect={selectSendRecipient}
                    />
                  ) : null}
                </View>
              </SectionCard>
            ) : null}

            {sendStep === 3 ? (
              <SectionCard
                title={copy.amountTitle}
                subtitle={`${confirmedSendCarrier ?? ''} · ${sendProductType === 'airtime' ? copy.orderTypeAirtime : copy.orderTypeData}`}>
                <View style={styles.sectionStack}>
                  <View style={styles.inputGroup}>
                    <TextInput
                      accessibilityLabel={copy.searchPlaceholder}
                      value={productSearch}
                      onChangeText={setProductSearch}
                      onFocus={scrollFocusedInput}
                      placeholder={copy.searchPlaceholder}
                      placeholderTextColor={Colors.light.muted}
                      autoCapitalize="none"
                      autoCorrect={false}
                      clearButtonMode="while-editing"
                      style={styles.input}
                    />
                  </View>
                  {visibleSendProductsUnavailable ? (
                    <Text accessibilityRole="alert" style={styles.errorText}>{copy.noCheckoutProducts}</Text>
                  ) : null}
                  {sendRecipientMessage ? <Text style={styles.noteText}>{sendRecipientMessage}</Text> : null}
                  <View style={styles.productGrid}>
                    {filteredSendProducts.length ? (
                      filteredSendProducts.map((product) => (
                        <TopUpAmountCard
                          key={product.id}
                          product={product}
                          selected={product.id === selectedSendProductId}
                          fullWidth
                          labels={{
                            recipientReceives: copy.recipientReceives,
                            price: copy.serviceTotal,
                            airtime: copy.airtimeTitle,
                            data: copy.dataTitle,
                            selected: copy.selected,
                            youPay: copy.servicePrice,
                            fee: copy.serviceFee,
                          }}
                          onPress={() => {
                            trackAnalyticsEvent('topup_product_selected', {
                              flow: sendProductType === 'airtime' ? 'phone_credit' : 'data_bundle',
                              carrier: analyticsCarrier(product.carrier),
                              product_type: product.productType,
                              product_id: product.id,
                              price_usd: product.totalUsd,
                            });
                            setSelectedSendProductId(product.id);
                            setSendError(null);
                            setSendPaymentNotice(null);
                          }}
                        />
                      ))
                    ) : productsLoading ? (
                      <Text style={styles.emptyText}>{copy.loadingProducts}</Text>
                    ) : productsLoadFailed ? (
                      <Text accessibilityRole="alert" style={styles.errorText}>{copy.catalogUnavailable}</Text>
                    ) : catalogProducts.length === 0 ? (
                      <Text style={styles.emptyText}>{copy.noCheckoutProducts}</Text>
                    ) : (
                      <Text style={styles.emptyText}>{copy.noMatchingProducts}</Text>
                    )}
                  </View>
                  <View style={styles.actionStack}>
                    <PrimaryButton
                      label={copy.continue}
                      onPress={() => setSendStep(4)}
                      disabled={!selectedSendProduct || carrierMismatch || unresolvedSendCarrierMismatch || !sendCarrierConfirmed || sendCheckoutBlocked}
                    />
                    <PrimaryButton label={copy.back} onPress={() => setSendStep(2)} variant="secondary" />
                  </View>
                </View>
              </SectionCard>
            ) : null}

            {sendStep === 4 && confirmedReceipt ? (
              <SectionCard title={t('receiptViewTitle')}>
                <TransactionReceipt
                  receipt={confirmedReceipt}
                  language={language}
                  shareMessage={receiptShareMessage}
                  shareBusy={receiptShareBusy}
                  onShareWhatsApp={() => void handleReceiptWhatsApp()}
                  onShareNative={() => void handleReceiptNativeShare()}
                  onCopy={() => void handleReceiptCopy()}
                  onDone={handleReceiptDone}
                />
              </SectionCard>
            ) : null}

            {sendStep === 4 && !confirmedReceipt ? (
              <SectionCard title={copy.reviewTitle} subtitle={copy.reviewSubtitle}>
                <View style={styles.sectionStack}>
                  <View style={styles.summaryCard}>
                    {sendReviewSummary.map((row) => (
                      <SummaryRow
                        key={row.label}
                        label={row.label}
                        value={row.value}
                        strong={row.strong}
                        prominent={row.prominent}
                      />
                    ))}
                  </View>
                  <Text style={styles.noteText}>{copy.securePayment}</Text>
                  {carrierMismatch ? (
                    <Text accessibilityRole="alert" style={styles.warningText}>
                      {t('productCarrierMismatch', {
                        productCarrier: selectedSendProduct?.carrier ?? '',
                        detectedCarrier: detectedSendCarrier ?? confirmedSendCarrier ?? '',
                      })}
                    </Text>
                  ) : null}
                  {sendCheckoutBlocked ? (
                    <Text accessibilityRole="alert" style={styles.errorText}>{copy.productUnavailable}</Text>
                  ) : null}
                  {sendError ? <Text accessibilityRole="alert" style={styles.errorText}>{sendError}</Text> : null}
                  {paymentNotice ? (
                    <Text accessibilityRole="alert" style={styles.noteText}>
                      {paymentNotice}
                    </Text>
                  ) : null}
                  {sendRecipientMessage ? <Text style={styles.noteText}>{sendRecipientMessage}</Text> : null}
                  <View style={styles.actionStack}>
                    <PrimaryButton
                      label={
                        sendPaymentPhase === 'processing'
                          ? copy.checkPaymentStatus
                          : sendPaymentPhase === 'preparing'
                            ? copy.preparingPayment
                            : copy.continueToPayment
                      }
                      onPress={() => void (sendPaymentPhase === 'processing' ? refreshPaymentStatus() : confirmSendOrder())}
                      disabled={
                        sendSubmitting ||
                        sendPaymentPhase === 'confirmed' ||
                        !selectedSendProduct ||
                        sendCheckoutBlocked ||
                        !senderPhoneValid ||
                        !sendPhoneValid ||
                        !confirmedSendCarrier ||
                        !sendCarrierConfirmed ||
                        carrierMismatch ||
                        unresolvedSendCarrierMismatch
                      }
                    />
                    <PrimaryButton label={copy.back} onPress={() => setSendStep(3)} variant="secondary" />
                  </View>
                </View>
              </SectionCard>
            ) : null}
          </View>
        </View>
      </ScrollView>
      </KeyboardAvoidingView>

      <Modal visible={requestModalVisible} transparent animationType="slide" onRequestClose={() => router.back()}>
        <KeyboardAvoidingView
          behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
          style={styles.requestModalOverlay}>
          <View style={styles.requestModalSheet}>
            <ScrollView
              contentContainerStyle={[styles.requestModalContainer, { paddingBottom: Spacing.xxl + insets.bottom }]}
              keyboardDismissMode="interactive"
              keyboardShouldPersistTaps="handled"
              showsVerticalScrollIndicator={false}>
              <View style={styles.flowStack}>
                <View style={styles.flowHeader}>
                  <View style={styles.flowHeaderText}>
                    <Text style={styles.flowLabel}>{requestStepLabel}</Text>
                    <Text style={styles.flowTitle}>Request Data</Text>
                    <Text style={styles.flowSubtitle}>{t('createLinkFamilyCanPay')}</Text>
                  </View>
                  <Pressable
                    accessibilityRole="button"
                    onPress={() => router.back()}
                    style={styles.modalHeaderCloseButton}>
                    <Text style={styles.modalHeaderCloseText}>{t('close')}</Text>
                  </Pressable>
                </View>

                {requestStep === 1 ? (
                  <SectionCard title="Who needs data?" subtitle="Enter a valid Haiti +509 mobile number.">
                    <View style={styles.sectionStack}>
                      <View style={styles.inputGroup}>
                        <Text style={styles.inputLabel}>{t('phoneNumber')}</Text>
                        <TextInput
                          value={requestPhoneNumber}
                          onChangeText={(value) => {
                            setRequestPhoneNumber(value);
                            setRequestSelectedRecipientId(null);
                            setRequestError(null);
                          }}
                          placeholder="+509 34 12 34 56"
                          placeholderTextColor={Colors.light.muted}
                          keyboardType="phone-pad"
                          textContentType="telephoneNumber"
                          style={styles.input}
                        />
                        {requestPhoneError ? <Text style={styles.errorText}>{requestPhoneError}</Text> : null}
                      </View>
                      {requestPhoneNumber.trim() ? (
                        detectedRequestCarrier ? (
                          <View style={styles.carrierConfirmationRow}>
                            <Text style={styles.inputLabel}>{`${t('carrierSuggested')}: ${detectedRequestCarrier}`}</Text>
                            <Pressable onPress={() => setRequestCarrierManual(true)} style={styles.carrierChangeButton}>
                              <Text style={styles.carrierChangeText}>{t('change')}</Text>
                            </Pressable>
                          </View>
                        ) : (
                          <Text style={styles.noteText}>{t('carrierCouldNotBeDetected')}</Text>
                        )
                      ) : null}
                      {!detectedRequestCarrier || requestCarrierManual ? (
                        <CarrierChoice value={requestCarrier} options={carrierOptions} onChange={changeRequestCarrier} />
                      ) : null}
                      <View style={styles.actionRow}>
                        <PrimaryButton
                          label={t('backWithArrow')}
                          onPress={() => router.back()}
                          variant="secondary"
                          style={styles.actionButtonFlex}
                        />
                        <PrimaryButton
                          label={t('continueWithArrow')}
                          onPress={() => {
                            if (requestCarrier) {
                              trackAnalyticsEvent('recipient_phone_valid', {
                                flow: 'request_data',
                                carrier: analyticsCarrier(requestCarrier),
                              });
                            }
                            setRequestStep(2);
                          }}
                          disabled={!requestPhoneValid || !requestCarrier}
                          style={styles.actionButtonFlex}
                        />
                      </View>
                    </View>
                  </SectionCard>
                ) : null}

                {requestStep === 2 ? (
                  <SectionCard title={t('socialData')} subtitle={t('chooseSocialDataProducts')}>
                    <View style={styles.sectionStack}>
                      <Pressable accessibilityRole="button" onPress={() => setRequestStep(1)} style={styles.backButton}>
                        <Text style={styles.backButtonText}>{t('backWithArrow')}</Text>
                      </Pressable>
                      <View style={styles.inputGroup}>
                        <TextInput
                          value={requestProductSearch}
                          onChangeText={setRequestProductSearch}
                          placeholder={t('searchProducts')}
                          placeholderTextColor={Colors.light.muted}
                          autoCapitalize="none"
                          autoCorrect={false}
                          clearButtonMode="while-editing"
                          style={styles.input}
                        />
                      </View>
                      {filteredRequestProducts.length > 0 &&
                      filteredRequestProducts.every((product) => !isCheckoutReadyProduct(product)) ? (
                        <Text accessibilityRole="alert" style={styles.errorText}>{copy.noCheckoutProducts}</Text>
                      ) : null}
                      <View style={styles.productGrid}>
                        {filteredRequestProducts.length ? (
                          filteredRequestProducts.map((product) => (
                            <TopUpAmountCard
                              key={product.id}
                              product={product}
                              selected={product.id === selectedRequestProductId}
                              onPress={() => {
                                trackAnalyticsEvent('request_product_selected', {
                                  carrier: analyticsCarrier(product.carrier),
                                  product_id: product.id,
                                  price_usd: product.totalUsd,
                                });
                                setSelectedRequestProductId(product.id);
                                setRequestCarrier(product.carrier);
                                setRequestError(null);
                                setRequestStep(3);
                              }}
                            />
                          ))
                        ) : productsLoading ? (
                          <Text style={styles.emptyText}>{copy.loadingProducts}</Text>
                        ) : productsLoadFailed ? (
                          <Text accessibilityRole="alert" style={styles.errorText}>{copy.catalogUnavailable}</Text>
                        ) : (
                          <Text style={styles.emptyText}>{t('noMatchingProducts')}</Text>
                        )}
                      </View>
                    </View>
                  </SectionCard>
                ) : null}

                {requestStep === 3 ? (
                  <SectionCard title={t('reviewRequest')} subtitle={t('familyReviewBeforeContinuing')}>
                    <View style={styles.sectionStack}>
                      <View style={styles.summaryCard}>
                        {requestReviewSummary.map((row) => (
                          <SummaryRow key={row.label} label={row.label} value={row.value} strong={row.strong} />
                        ))}
                      </View>
                      {requestEditNote ? <Text style={styles.editNoteText}>{requestEditNote}</Text> : null}
                      {!isRegisteredCustomer ? (
                        <>
                          <Text style={styles.warningText}>{t('signInRequiredBeforeRequestLink')}</Text>
                          <View style={styles.actionRow}>
                            <PrimaryButton
                              label={t('backWithArrow')}
                              onPress={() => setRequestStep(2)}
                              variant="secondary"
                              style={styles.actionButtonFlex}
                            />
                            <PrimaryButton
                              label={t('signIn')}
                              onPress={() => router.push('/login')}
                              style={styles.actionButtonFlex}
                            />
                          </View>
                        </>
                      ) : (
                        <>
                          {requestCheckoutBlocked ? (
                            <Text accessibilityRole="alert" style={styles.errorText}>{copy.productUnavailable}</Text>
                          ) : null}
                          {requestError ? <Text style={styles.errorText}>{requestError}</Text> : null}
                          <View style={styles.actionRow}>
                            <PrimaryButton
                              label={t('backWithArrow')}
                              onPress={() => setRequestStep(2)}
                              variant="secondary"
                              style={styles.actionButtonFlex}
                            />
                            <PrimaryButton
                              label={t('createRequestLink')}
                              onPress={createRequest}
                              disabled={requestBusy || !selectedRequestProduct || requestCheckoutBlocked || !requestPhoneValid}
                              style={styles.actionButtonFlex}
                            />
                          </View>
                        </>
                      )}
                    </View>
                  </SectionCard>
                ) : null}

                {requestStep === 4 ? (
                  <SectionCard title={t('requestLinkCreated')} subtitle={t('requestLinkCreatedSubtitle')}>
                    <View style={styles.sectionStack}>
                      <Text style={styles.bodyText}>{t('requestLinkReadyShare')}</Text>
                      {requestLink ? <Text style={styles.linkText}>{requestLink}</Text> : null}
                      {requestStatus ? <Text style={styles.noteText}>{requestStatus}</Text> : null}
                      {requestRecipientMessage ? <Text style={styles.noteText}>{requestRecipientMessage}</Text> : null}
                      <View style={styles.shareGrid}>
                        <SharePill label="Share on WhatsApp" onPress={() => void handleWhatsAppShare()} />
                        <SharePill label="Share" onPress={() => void handleShare()} />
                        <SharePill label={t('copyLink')} onPress={handleCopyLink} />
                      </View>
                      <PrimaryButton label={t('createAnotherRequestButton')} onPress={createAnotherRequest} />
                    </View>
                  </SectionCard>
                ) : null}
              </View>
            </ScrollView>
          </View>
        </KeyboardAvoidingView>
      </Modal>
    </>
  );
}

function ServiceChoice({
  title,
  description,
  icon,
  selected,
  onPress,
}: {
  title: string;
  description: string;
  icon: { ios: 'iphone' | 'wifi'; android: 'smartphone' | 'wifi'; web: 'smartphone' | 'wifi' };
  selected: boolean;
  onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="radio"
      accessibilityState={{ checked: selected }}
      aria-checked={selected}
      accessibilityLabel={`${title}. ${description}`}
      onPress={onPress}
      style={({ pressed }) => [
        styles.serviceChoice,
        selected && styles.serviceChoiceSelected,
        pressed && styles.serviceChoicePressed,
      ]}>
      <View style={styles.serviceIconTile}>
        <SymbolView name={icon} size={24} tintColor={Colors.light.primary} style={styles.serviceIcon} />
      </View>
      <View style={styles.serviceChoiceText}>
        <Text style={styles.serviceChoiceTitle}>{title}</Text>
        <Text style={styles.serviceChoiceDescription}>{description}</Text>
      </View>
      <SymbolView
        name={selected
          ? { ios: 'checkmark.circle.fill', android: 'check_circle', web: 'check_circle' }
          : { ios: 'circle', android: 'radio_button_unchecked', web: 'radio_button_unchecked' }}
        size={22}
        tintColor={selected ? Colors.light.primary : Colors.light.border}
        style={styles.serviceMark}
      />
    </Pressable>
  );
}

function ProgressIndicator({
  step,
  labels,
  stepLabel,
}: {
  step: SendStep;
  labels: AirtimeCopy['steps'];
  stepLabel: string;
}) {
  return (
    <View
      accessibilityRole="progressbar"
      accessibilityLabel={`${stepLabel} ${step} / 4: ${labels[step - 1]}`}
      accessibilityValue={{ min: 1, max: 4, now: step }}
      style={styles.progressBlock}>
      <Text style={styles.progressCount}>{`${stepLabel} ${step} / 4`}</Text>
      <View style={styles.progressSegments}>
        {labels.map((label, index) => (
          <View
            key={label}
            style={[styles.progressSegment, index + 1 <= step && styles.progressSegmentActive]}
          />
        ))}
      </View>
    </View>
  );
}

function SavedRecipientsPicker({
  title,
  subtitle,
  recipients,
  loading,
  error,
  selectedRecipientId,
  onSelect,
}: {
  title: string;
  subtitle: string;
  recipients: SavedRecipientRecord[];
  loading: boolean;
  error: string | null;
  selectedRecipientId: string | null;
  onSelect: (recipient: SavedRecipientRecord) => void;
}) {
  return (
    <View style={styles.savedRecipientsBlock}>
      <View style={styles.savedRecipientsHeader}>
        <View style={styles.savedRecipientsHeaderText}>
          <Text style={styles.savedRecipientsTitle}>{title}</Text>
          <Text style={styles.savedRecipientsSubtitle}>{subtitle}</Text>
        </View>
      </View>
      {loading ? <Text style={styles.loadingText}>{t('loadingSavedRecipients')}</Text> : null}
      {!loading && error ? (
        <Text accessibilityRole="alert" style={styles.errorText}>{error}</Text>
      ) : null}
      {!loading && !error && recipients.length === 0 ? (
        <Text style={styles.emptyText}>{t('noSavedRecipients')}</Text>
      ) : null}
      <View style={styles.savedRecipientList}>
        {recipients.map((recipient) => {
          const selected = recipient.id === selectedRecipientId;
          return (
            <Pressable
              key={recipient.id}
              accessibilityRole="button"
              onPress={() => onSelect(recipient)}
              style={({ pressed }) => [
                styles.savedRecipientRow,
                selected && styles.savedRecipientRowSelected,
                pressed && styles.savedRecipientRowPressed,
              ]}>
              <View style={styles.savedRecipientCopy}>
                <Text style={styles.savedRecipientName}>{recipient.name}</Text>
                <Text style={styles.savedRecipientMeta}>
                  {recipient.carrier} · {recipient.phoneNumber}
                </Text>
              </View>
              <Text style={[styles.savedRecipientAction, selected && styles.savedRecipientActionSelected]}>
                {t('useRecipient')}
              </Text>
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}

function RecipientSaveToggle({
  checked,
  label,
  onToggle,
}: {
  checked: boolean;
  label: string;
  onToggle: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="checkbox"
      accessibilityState={{ checked }}
      onPress={onToggle}
      style={styles.saveToggleRow}>
      <View style={[styles.saveToggleBox, checked && styles.saveToggleBoxChecked]}>
        {checked ? <Text style={styles.saveToggleMark}>✓</Text> : null}
      </View>
      <Text style={styles.saveToggleLabel}>{label}</Text>
    </Pressable>
  );
}

function SummaryRow({
  label,
  value,
  strong,
  prominent,
}: {
  label: string;
  value: string;
  strong?: boolean;
  prominent?: boolean;
}) {
  return (
    <View style={[styles.summaryRow, prominent && styles.summaryRowProminent]}>
      <Text style={[styles.summaryLabel, prominent && styles.summaryLabelProminent]}>{label}</Text>
      <Text style={[styles.summaryValue, strong && styles.summaryValueStrong, prominent && styles.summaryValueProminent]}>
        {value}
      </Text>
    </View>
  );
}

function paymentPhaseMessage(phase: PaymentAttemptPhase | null, delivered: boolean, copy: AirtimeCopy) {
  switch (phase) {
    case 'preparing':
      return copy.preparingPayment;
    case 'canceled':
      return copy.paymentCanceled;
    case 'unsuccessful':
      return copy.paymentUnsuccessful;
    case 'processing':
      return copy.paymentProcessing;
    case 'confirmed':
      return delivered ? copy.paymentConfirmedDelivered : copy.paymentConfirmed;
    case 'unavailable':
      return copy.paymentUnavailable;
    case 'web_unavailable':
      return copy.webPaymentUnavailable;
    default:
      return null;
  }
}

function SharePill({ label, onPress }: { label: string; onPress: () => void }) {
  return (
    <Pressable accessibilityRole="button" onPress={onPress} style={styles.sharePill}>
      <Text style={styles.shareText}>{label}</Text>
    </Pressable>
  );
}

function dedupeAirtimeProducts(products: TopUpProduct[]) {
  const seenAirtimeAmounts = new Set<string>();
  const nextProducts: TopUpProduct[] = [];

  for (const product of products) {
    if (product.productType !== 'airtime') {
      nextProducts.push(product);
      continue;
    }

    const productKey = `${product.carrier}:${product.amountUsd}`;
    if (seenAirtimeAmounts.has(productKey)) {
      continue;
    }

    seenAirtimeAmounts.add(productKey);
    nextProducts.push(product);
  }

  return nextProducts;
}

function resolveSelectedTopUpProduct(
  products: TopUpProduct[],
  selectedProduct: TopUpProduct | null,
  confirmedCarrier: TopUpCarrier | null
) {
  if (!selectedProduct || selectedProduct.productType !== 'airtime' || !confirmedCarrier) {
    return selectedProduct;
  }

  return (
    products.find(
      (product) =>
        product.active &&
        product.productType === 'airtime' &&
        product.carrier === confirmedCarrier &&
        product.amountUsd === selectedProduct.amountUsd
    ) ?? selectedProduct
  );
}

function modeSubtitle(mode: UserMode) {
  return mode === 'diaspora_supporter'
    ? 'Diaspora Supporter mode keeps the focus on family support.'
    : 'Haiti User mode keeps the focus on requests and results.';
}

function formatCurrency(value: number) {
  return Number.isInteger(value) ? `$${value}` : `$${value.toFixed(2)}`;
}

function haitiNationalDigits(phone: string) {
  const digits = phone.replace(/\D/g, '');
  if (digits.startsWith('509')) {
    return digits.slice(3);
  }
  return digits;
}

function withHaitiPrefix(nationalNumber: string) {
  const digits = nationalNumber.replace(/\D/g, '').replace(/^509/, '');
  return digits ? `+509${digits}` : '';
}

function formatHaitiPhoneForReview(value: string) {
  const normalized = normalizeHaitiPhoneForDisplay(value);
  if (!normalized) {
    return value;
  }

  return normalized.replace(/^\+509(\d{2})(\d{2})(\d{2})(\d{2})$/, '+509 $1 $2 $3 $4');
}

function isUuid(value: string) {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}

function isCheckoutReadyProduct(product: TopUpProduct) {
  return isUuid(product.id) && isProductMappedForDtone(product);
}

const styles = StyleSheet.create({
  checkoutAvoider: {
    flex: 1,
  },
  container: {
    flexGrow: 1,
    paddingHorizontal: Spacing.lg,
    paddingTop: Spacing.xxl,
    paddingBottom: 96,
    backgroundColor: Colors.light.background,
  },
  compactContainer: {
    paddingTop: Spacing.md,
  },
  content: {
    width: '100%',
    maxWidth: Layout.contentMaxWidth,
    alignSelf: 'center',
    gap: Spacing.xl,
  },
  compactContent: {
    gap: Spacing.sm,
  },
  hero: {
    maxWidth: Layout.readingMaxWidth,
    gap: Spacing.sm,
  },
  title: {
    ...Typography.display,
    fontFamily: Fonts.semiBold,
    color: Colors.light.text,
  },
  subtitle: {
    ...Typography.body,
    fontFamily: Fonts.regular,
    color: Colors.light.textSecondary,
  },
  bodyText: {
    fontSize: 15,
    lineHeight: 22,
    color: Colors.light.text,
  },
  noteText: {
    fontSize: 14,
    lineHeight: 20,
    color: Colors.light.textSecondary,
    fontWeight: '600',
  },
  carrierConfirmationRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: Spacing.sm,
    paddingHorizontal: Spacing.md,
    paddingVertical: Spacing.sm,
    borderRadius: Radius.md,
    borderWidth: 1,
    borderColor: Colors.light.border,
    backgroundColor: Colors.light.surface,
  },
  carrierConfirmInline: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    flexWrap: 'wrap',
    gap: Spacing.xs,
  },
  carrierConfirmHint: {
    fontSize: 14,
    lineHeight: 20,
    color: Colors.light.textSecondary,
  },
  carrierConfirmButton: {
    minHeight: Layout.minTouchTarget,
    justifyContent: 'center',
    paddingHorizontal: Spacing.sm,
  },
  carrierConfirmedNote: {
    fontSize: 14,
    lineHeight: 20,
    color: Colors.light.primary,
    fontWeight: '700',
  },
  carrierChangeButton: {
    minHeight: Layout.minTouchTarget,
    justifyContent: 'center',
    paddingHorizontal: Spacing.sm,
    paddingVertical: Spacing.xs,
  },
  carrierChangeText: {
    fontSize: 14,
    lineHeight: 20,
    color: Colors.light.primary,
    fontWeight: '700',
  },
  backButton: {
    alignSelf: 'flex-start',
    paddingHorizontal: 0,
    paddingVertical: 4,
  },
  backButtonText: {
    fontSize: 14,
    lineHeight: 20,
    color: Colors.light.text,
    fontWeight: '600',
  },
  actionRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: Spacing.sm,
    alignItems: 'stretch',
  },
  actionStack: {
    gap: Spacing.sm,
    marginTop: Spacing.sm,
  },
  stepTwoActions: {
    marginTop: 0,
  },
  groupTitle: {
    fontFamily: Fonts.medium,
    fontSize: 16,
    lineHeight: 22,
    fontWeight: '500',
    color: Colors.light.text,
  },
  phoneRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.xs,
  },
  haitiPrefix: {
    minHeight: Layout.minTouchTarget,
    minWidth: 72,
    borderRadius: Radius.md,
    borderWidth: 1,
    borderColor: Colors.light.border,
    backgroundColor: Colors.light.surfaceMuted,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: Spacing.sm,
  },
  haitiPrefixText: {
    fontFamily: Fonts.medium,
    fontSize: 16,
    lineHeight: 22,
    fontWeight: '500',
    color: Colors.light.text,
  },
  phoneInput: {
    flex: 1,
    minWidth: 0,
    minHeight: Layout.minTouchTarget,
    borderRadius: Radius.md,
    borderWidth: 1,
    borderColor: Colors.light.border,
    backgroundColor: Colors.light.surface,
    paddingHorizontal: Spacing.md,
    color: Colors.light.text,
    fontFamily: Fonts.regular,
    fontSize: 16,
  },
  actionButtonFlex: {
    flex: 1,
    minWidth: 150,
    width: 'auto',
  },
  editNoteText: {
    fontSize: 13,
    lineHeight: 18,
    color: Colors.light.textSecondary,
    fontWeight: '600',
  },
  warningText: {
    fontSize: 14,
    lineHeight: 20,
    color: Colors.light.danger,
    fontWeight: '600',
  },
  errorText: {
    fontSize: 14,
    lineHeight: 20,
    color: Colors.light.warning,
    fontWeight: '600',
  },
  emptyText: {
    fontSize: 14,
    lineHeight: 20,
    color: Colors.light.textSecondary,
  },
  loadingText: {
    marginTop: Spacing.sm,
    fontSize: 14,
    lineHeight: 20,
    color: Colors.light.textSecondary,
  },
  serviceGrid: {
    gap: Spacing.sm,
    marginBottom: Spacing.md,
  },
  serviceGridWide: {
    flexDirection: 'row',
  },
  serviceChoice: {
    minHeight: 88,
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.md,
    paddingHorizontal: Spacing.md,
    paddingVertical: Spacing.md,
    borderRadius: Radius.lg,
    borderWidth: 1,
    borderColor: Colors.light.border,
    backgroundColor: Colors.light.surface,
  },
  serviceChoiceSelected: {
    borderColor: Colors.light.primary,
    backgroundColor: Colors.light.primarySoft,
  },
  serviceChoicePressed: {
    opacity: 0.72,
  },
  serviceIconTile: {
    width: 48,
    height: 48,
    flexShrink: 0,
    borderRadius: 14,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: Colors.light.surfaceMuted,
  },
  serviceIcon: {
    width: 24,
    height: 24,
  },
  serviceChoiceText: {
    flex: 1,
    minWidth: 0,
    gap: 2,
  },
  serviceChoiceTitle: {
    fontFamily: Fonts.medium,
    fontSize: 18,
    lineHeight: 24,
    fontWeight: '500',
    color: Colors.light.text,
  },
  serviceChoiceDescription: {
    fontFamily: Fonts.regular,
    fontSize: 15,
    lineHeight: 21,
    fontWeight: '400',
    color: Colors.light.textSecondary,
  },
  serviceMark: {
    width: 22,
    height: 22,
    flexShrink: 0,
  },
  flowStack: {
    gap: Spacing.lg,
  },
  draftStepRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'flex-end',
    gap: Spacing.sm,
  },
  draftProgress: {
    flex: 1,
    minWidth: 0,
  },
  restartAction: {
    minHeight: 44,
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.xxs,
    paddingHorizontal: Spacing.sm,
  },
  restartActionText: {
    fontFamily: Fonts.semiBold,
    fontSize: 14,
    color: Colors.light.primary,
  },
  progressBlock: {
    gap: Spacing.sm,
  },
  progressTextRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'baseline',
    justifyContent: 'space-between',
    gap: Spacing.xs,
  },
  progressCount: {
    ...Typography.label,
    fontFamily: Fonts.semiBold,
    color: Colors.light.textSecondary,
  },
  progressCurrent: {
    ...Typography.label,
    fontFamily: Fonts.semiBold,
    color: Colors.light.text,
  },
  progressSegments: {
    flexDirection: 'row',
    gap: 6,
  },
  progressSegment: {
    flex: 1,
    height: 4,
    borderRadius: Radius.round,
    backgroundColor: Colors.light.border,
  },
  progressSegmentActive: {
    backgroundColor: Colors.light.primary,
  },
  progressDots: {
    flexDirection: 'row',
    gap: Spacing.xs,
  },
  progressDotItem: {
    flex: 1,
    minWidth: 0,
    gap: Spacing.xxs,
  },
  progressDot: {
    width: 8,
    height: 8,
    borderRadius: Radius.round,
    backgroundColor: Colors.light.border,
  },
  progressDotActive: {
    backgroundColor: Colors.light.gold,
  },
  progressDotLabel: {
    fontFamily: Fonts.regular,
    fontSize: 12,
    lineHeight: 16,
    color: Colors.light.textSecondary,
  },
  progressDotLabelActive: {
    fontFamily: Fonts.semiBold,
    color: Colors.light.text,
  },
  flowHeader: {
    flexDirection: 'row',
    gap: Spacing.md,
    alignItems: 'flex-start',
    justifyContent: 'space-between',
  },
  flowHeaderText: {
    flex: 1,
    gap: 4,
  },
  modalHeaderCloseButton: {
    paddingHorizontal: 0,
    paddingVertical: 4,
    marginTop: 2,
  },
  modalHeaderCloseText: {
    fontSize: 14,
    lineHeight: 20,
    color: Colors.light.text,
    fontWeight: '600',
  },
  flowLabel: {
    fontSize: 12,
    lineHeight: 16,
    color: Colors.light.textSecondary,
    fontWeight: '600',
    letterSpacing: 0.9,
  },
  flowTitle: {
    fontSize: 24,
    lineHeight: 30,
    fontWeight: '600',
    color: Colors.light.text,
  },
  flowSubtitle: {
    fontSize: 14,
    lineHeight: 20,
    color: Colors.light.textSecondary,
  },
  modalOverlay: {
    flex: 1,
    backgroundColor: 'rgba(17, 24, 39, 0.48)',
    justifyContent: 'center',
    paddingHorizontal: Spacing.lg,
  },
  draftModalCard: {
    borderRadius: Radius.xl,
    backgroundColor: '#FFFFFF',
    padding: Spacing.xl,
    gap: Spacing.md,
  },
  draftModalIcon: {
    alignSelf: 'center',
  },
  draftModalActions: {
    gap: Spacing.sm,
    marginTop: Spacing.sm,
  },
  modalCard: {
    borderRadius: Radius.xl,
    backgroundColor: Colors.light.surface,
    borderWidth: 1,
    borderColor: Colors.light.border,
    padding: Spacing.lg,
    gap: Spacing.md,
  },
  modalTitle: {
    fontSize: 22,
    lineHeight: 28,
    fontWeight: '600',
    color: Colors.light.text,
  },
  modalSubtitle: {
    fontSize: 14,
    lineHeight: 20,
    color: Colors.light.textSecondary,
  },
  modalHelper: {
    fontSize: 13,
    lineHeight: 18,
    color: Colors.light.textSecondary,
  },
  modalError: {
    fontSize: 13,
    lineHeight: 18,
    color: Colors.light.danger,
    fontWeight: '600',
  },
  modalSuccess: {
    fontSize: 13,
    lineHeight: 18,
    color: Colors.light.success,
    fontWeight: '600',
  },
  modalCancelButton: {
    alignSelf: 'flex-start',
    paddingVertical: 4,
  },
  modalCancelText: {
    fontSize: 13,
    lineHeight: 18,
    color: Colors.light.textSecondary,
    fontWeight: '600',
  },
  requestModalOverlay: {
    flex: 1,
    backgroundColor: 'rgba(17, 24, 39, 0.48)',
    justifyContent: 'flex-end',
  },
  requestModalSheet: {
    maxHeight: '92%',
    borderTopLeftRadius: Radius.xl,
    borderTopRightRadius: Radius.xl,
    backgroundColor: Colors.light.background,
    overflow: 'hidden',
  },
  requestModalContainer: {
    paddingHorizontal: Spacing.lg,
    paddingTop: Spacing.lg,
    paddingBottom: Spacing.xxl,
    gap: Spacing.md,
  },
  sectionStack: {
    gap: Spacing.sm,
  },
  stepTwoStack: {
    gap: Spacing.sm,
  },
  optionalNamesToggle: {
    minHeight: Layout.minTouchTarget,
    justifyContent: 'center',
    alignSelf: 'flex-start',
  },
  optionalNamesText: {
    color: Colors.light.primary,
    fontFamily: Fonts.semiBold,
    fontSize: 15,
    lineHeight: 22,
    fontWeight: '600',
  },
  optionalNamesFields: {
    gap: Spacing.sm,
  },
  inputGroup: {
    gap: 6,
  },
  inputLabel: {
    fontSize: 13,
    lineHeight: 18,
    color: Colors.light.textSecondary,
    fontWeight: '600',
  },
  input: {
    minHeight: 48,
    borderRadius: Radius.md,
    borderWidth: 1,
    borderColor: Colors.light.border,
    backgroundColor: Colors.light.background,
    paddingHorizontal: Spacing.md,
    paddingVertical: 12,
    fontSize: 16,
    color: Colors.light.text,
  },
  productGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: Spacing.sm,
  },
  summaryCard: {
    padding: Spacing.lg,
    borderRadius: Radius.lg,
    backgroundColor: Colors.light.surfaceAlt,
    borderWidth: 1,
    borderColor: Colors.light.border,
    gap: Spacing.sm,
  },
  summaryRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    gap: Spacing.md,
  },
  summaryLabel: {
    fontSize: 14,
    lineHeight: 20,
    color: Colors.light.muted,
    fontWeight: '600',
  },
  summaryValue: {
    fontSize: 14,
    lineHeight: 20,
    color: Colors.light.text,
    fontWeight: '600',
    textAlign: 'right',
    flexShrink: 1,
  },
  summaryRowProminent: {
    alignItems: 'flex-start',
    paddingBottom: Spacing.xs,
  },
  summaryLabelProminent: {
    color: Colors.light.text,
  },
  summaryValueProminent: {
    color: Colors.light.primary,
    fontFamily: Fonts.semiBold,
    fontSize: 22,
    lineHeight: 28,
    fontWeight: '600',
  },
  summaryValueStrong: {
    color: Colors.light.text,
    fontSize: 18,
    lineHeight: 24,
    fontWeight: '700',
  },
  paymentConfirmedText: {
    fontSize: 14,
    lineHeight: 20,
    color: Colors.light.success,
    fontWeight: '700',
  },
  savedRecipientsBlock: {
    gap: Spacing.xs,
    padding: Spacing.md,
    borderRadius: Radius.lg,
    borderWidth: 1,
    borderColor: Colors.light.border,
    backgroundColor: Colors.light.surface,
  },
  savedRecipientsHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    gap: Spacing.sm,
  },
  savedRecipientsHeaderText: {
    flex: 1,
    gap: 2,
  },
  savedRecipientsTitle: {
    fontSize: 14,
    lineHeight: 20,
    fontWeight: '600',
    color: Colors.light.text,
  },
  savedRecipientsSubtitle: {
    fontSize: 13,
    lineHeight: 18,
    color: Colors.light.textSecondary,
  },
  savedRecipientList: {
    gap: Spacing.xs,
  },
  savedRecipientRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: Spacing.sm,
    paddingVertical: 12,
    paddingHorizontal: 12,
    borderRadius: Radius.md,
    borderWidth: 1,
    borderColor: Colors.light.border,
    backgroundColor: Colors.light.surfaceMuted,
  },
  savedRecipientRowSelected: {
    borderColor: Colors.light.primary,
    backgroundColor: Colors.light.primarySoft,
  },
  savedRecipientRowPressed: {
    opacity: 0.92,
  },
  savedRecipientCopy: {
    flex: 1,
    gap: 2,
  },
  savedRecipientName: {
    fontSize: 14,
    lineHeight: 20,
    color: Colors.light.text,
    fontWeight: '600',
  },
  savedRecipientMeta: {
    fontSize: 12,
    lineHeight: 16,
    color: Colors.light.textSecondary,
  },
  savedRecipientAction: {
    fontSize: 13,
    lineHeight: 18,
    color: Colors.light.primary,
    fontWeight: '600',
  },
  savedRecipientActionSelected: {
    color: Colors.light.primaryPressed,
  },
  saveToggleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.sm,
    paddingVertical: 4,
  },
  saveToggleBox: {
    width: 20,
    height: 20,
    borderRadius: 6,
    borderWidth: 1,
    borderColor: Colors.light.border,
    backgroundColor: Colors.light.surface,
    alignItems: 'center',
    justifyContent: 'center',
  },
  saveToggleBoxChecked: {
    borderColor: Colors.light.primary,
    backgroundColor: Colors.light.primary,
  },
  saveToggleMark: {
    color: '#FFFFFF',
    fontSize: 12,
    lineHeight: 14,
    fontWeight: '700',
  },
  saveToggleLabel: {
    flex: 1,
    fontSize: 14,
    lineHeight: 20,
    color: Colors.light.text,
    fontWeight: '500',
  },
  linkText: {
    fontSize: 14,
    lineHeight: 20,
    color: Colors.light.text,
    fontWeight: '600',
    textDecorationLine: 'underline',
  },
  shareGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: Spacing.sm,
  },
  sharePill: {
    paddingHorizontal: Spacing.md,
    paddingVertical: 10,
    minHeight: 42,
    borderRadius: Radius.lg,
    backgroundColor: Colors.light.surfaceAlt,
    borderWidth: 1,
    borderColor: Colors.light.border,
  },
  secondaryActionButton: {
    minHeight: 44,
    borderRadius: Radius.lg,
    borderWidth: 1,
    borderColor: Colors.light.border,
    backgroundColor: Colors.light.surface,
    alignItems: 'center',
    justifyContent: 'center',
  },
  secondaryActionText: {
    fontSize: 15,
    lineHeight: 20,
    fontWeight: '600',
    color: Colors.light.text,
  },
  shareText: {
    fontSize: 14,
    lineHeight: 20,
    fontWeight: '600',
    color: Colors.light.text,
  },
});
