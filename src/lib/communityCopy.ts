import type { LanguageCode } from '@/lib/i18n';
import type { CommunityCategory, CommunityProfile, CommunitySubcategory } from '@/lib/communityDiscovery';

type DemoDetail = Pick<CommunityProfile, 'name' | 'subcategory' | 'description'> & { services: { name: string }[] };
type CommunityCopy = {
  heading: string;
  intro: string;
  city: string;
  allCities: string;
  search: string;
  categories: Record<CommunityCategory, string>;
  subcategories: Record<CommunitySubcategory, string>;
  filters: string;
  categoryLabel: string;
  subcategoryLabel: string;
  reset: string;
  showResults: string;
  demoNotice: string;
  demoBadge: string;
  loading: string;
  loadError: string;
  emptyTitle: string;
  emptyDetail: string;
  clearFilters: string;
  close: string;
  featured: string;
  details: Record<string, DemoDetail>;
  profile: {
    back: string; about: string; services: string; serviceArea: string; languages: string;
    call: string; whatsapp: string; share: string; website: string; independentNotice: string;
    report: string; reportUnavailable: string; missingTitle: string; missingDetail: string;
    gallery: string;
    galleryImage: string;
    galleryPrevious: string;
    galleryNext: string;
    galleryUnavailable: string;
    languageNames: Record<LanguageCode, string>;
  };
};

export const communityCopy: Record<LanguageCode, CommunityCopy> = {
  ht: {
    heading: 'Kominote', intro: 'Dekouvri manje, sèvis ak moun nan zòn ou.', city: 'Vil', allCities: 'Tout vil',
    search: 'Chèche moun oswa sèvis', demoNotice: 'Egzanp pou devlopman sèlman. Pwofil sa yo pa piblik.',
    demoBadge: 'EGZANP', emptyTitle: 'Pa gen pwofil pou filtè sa yo',
    loading: 'Pwofil yo ap chaje…', loadError: 'Nou pa ka chaje pwofil yo kounye a.',
    emptyDetail: 'Eseye yon lòt vil, kategori oswa rechèch.', clearFilters: 'Efase filtè yo', close: 'Fèmen',
    featured: 'Pwofil kominote a',
    categories: { all: 'Tout', food: 'Manje ak traiteur', barbers: 'Kwafè', beauty: 'Bote',
      automotive: 'Otomobil', professional: 'Sèvis pwofesyonèl', other: 'Lòt sèvis' },
    filters: 'Filtè', categoryLabel: 'Kategori', subcategoryLabel: 'Soukategori',
    reset: 'Reyajiste', showResults: 'Montre rezilta yo',
    subcategories: { all: 'Tout', restaurants: 'Restoran', home_cooks: 'Kizinye lakay', catering: 'Traiteur',
      bakeries: 'Boulanjri', haircuts: 'Koupe cheve', beard_care: 'Swen bab', braiding: 'Tresi',
      nails: 'Zong', makeup: 'Makiyaj', auto_repair: 'Reparasyon machin', detailing: 'Netwayaj machin',
      tax_accounting: 'Taks ak kontablite', tax_services: 'Sèvis taks', legal: 'Sèvis legal', consulting: 'Konsèy',
      cleaning: 'Netwayaj', handyman: 'Travay kay', childcare: 'Gad timoun' },
    details: {
      'demo-ramsha': { name: 'Ramsha Corp', subcategory: 'Taks ak kontablite', description: 'Sèvis preparasyon taks ak kontablite.', services: [{ name: 'Preparasyon taks' }, { name: 'Kontablite' }] },
      'demo-barber': { name: 'Babye endepandan', subcategory: 'Koupe cheve', description: 'Koupe cheve ak swen bab.', services: [{ name: 'Koupe cheve' }, { name: 'Swen bab' }] },
      'demo-cook': { name: 'Kizinye lakay', subcategory: 'Manje lakay', description: 'Manje lakay pou vin chèche nan zòn nan.', services: [{ name: 'Manje lakay' }] },
      'demo-mechanic': { name: 'Mekanisyen endepandan', subcategory: 'Reparasyon machin', description: 'Antretyen ak reparasyon machin.', services: [{ name: 'Antretyen machin' }, { name: 'Reparasyon machin' }] },
      'demo-braider': { name: 'Trezè cheve', subcategory: 'Tresi', description: 'Sèvis tresi sou randevou.', services: [{ name: 'Tresi cheve' }] },
    },
    profile: { back: 'Tounen', about: 'Sou nou', services: 'Sèvis nou yo', serviceArea: 'Zòn sèvis',
      gallery: 'Foto pwodwi ak sèvis', galleryImage: 'Foto',
      galleryUnavailable: 'Foto a pa disponib.',
      galleryPrevious: 'Foto anvan an', galleryNext: 'Foto apre a',
      languages: 'Lang yo pale', call: 'Rele', whatsapp: 'WhatsApp', share: 'Pataje', website: 'Sit entènèt',
      independentNotice: 'Pwofil endepandan. Boulio pa bay sèvis sa yo.', report: 'Rapòte pwofil sa a',
      reportUnavailable: 'Rapò yo poko disponib.',
      missingTitle: 'Nou pa jwenn pwofil sa a', missingDetail: 'Pwofil la pa disponib.',
      languageNames: { ht: 'Kreyòl Ayisyen', en: 'Anglè', fr: 'Fransè', es: 'Panyòl', pt: 'Pòtigè' } },
  },
  en: {
    heading: 'Community', intro: 'Discover local food, services and people.', city: 'City', allCities: 'All cities',
    search: 'Search people or services', demoNotice: 'Development examples only. These profiles are not published.',
    demoBadge: 'DEMO', emptyTitle: 'No profiles match these filters',
    loading: 'Loading profiles…', loadError: 'Profiles are unavailable right now.',
    emptyDetail: 'Try another city, category or search.', clearFilters: 'Clear filters', close: 'Close',
    featured: 'Community profiles',
    categories: { all: 'All', food: 'Food & Catering', barbers: 'Barbers', beauty: 'Beauty',
      automotive: 'Automotive', professional: 'Professional Services', other: 'Other Services' },
    filters: 'Filters', categoryLabel: 'Category', subcategoryLabel: 'Subcategory',
    reset: 'Reset', showResults: 'Show results',
    subcategories: { all: 'All', restaurants: 'Restaurants', home_cooks: 'Home cooks', catering: 'Catering',
      bakeries: 'Bakeries', haircuts: 'Haircuts', beard_care: 'Beard care', braiding: 'Braiding',
      nails: 'Nails', makeup: 'Makeup', auto_repair: 'Auto repair', detailing: 'Car detailing',
      tax_accounting: 'Tax & accounting', tax_services: 'Tax Services', legal: 'Legal services', consulting: 'Consulting',
      cleaning: 'Cleaning', handyman: 'Handyman', childcare: 'Childcare' },
    details: {
      'demo-ramsha': { name: 'Ramsha Corp', subcategory: 'Tax & accounting', description: 'Tax preparation and accounting services.', services: [{ name: 'Tax preparation' }, { name: 'Accounting' }] },
      'demo-barber': { name: 'Independent barber', subcategory: 'Haircuts', description: 'Haircuts and beard care.', services: [{ name: 'Haircuts' }, { name: 'Beard care' }] },
      'demo-cook': { name: 'Home cook', subcategory: 'Home cooking', description: 'Home-style meals for local pickup.', services: [{ name: 'Home-style meals' }] },
      'demo-mechanic': { name: 'Independent mechanic', subcategory: 'Auto repair', description: 'Routine car maintenance and repairs.', services: [{ name: 'Routine maintenance' }, { name: 'Auto repair' }] },
      'demo-braider': { name: 'Hair braider', subcategory: 'Braiding', description: 'Hair braiding by appointment.', services: [{ name: 'Hair braiding' }] },
    },
    profile: { back: 'Back', about: 'About', services: 'Services offered', serviceArea: 'Service area',
      gallery: 'Product & Service Photos', galleryImage: 'Photo',
      galleryUnavailable: 'Photo unavailable.',
      galleryPrevious: 'Previous photo', galleryNext: 'Next photo',
      languages: 'Languages spoken', call: 'Call', whatsapp: 'WhatsApp', share: 'Share', website: 'Website',
      independentNotice: 'Independent profile. Boulio does not provide these services.', report: 'Report profile',
      reportUnavailable: 'Reporting is not available yet.',
      missingTitle: 'Profile not found', missingDetail: 'This profile is unavailable.',
      languageNames: { ht: 'Haitian Creole', en: 'English', fr: 'French', es: 'Spanish', pt: 'Portuguese' } },
  },
  fr: {
    heading: 'Communauté', intro: 'Découvrez les plats, services et personnes près de chez vous.', city: 'Ville', allCities: 'Toutes les villes',
    search: 'Rechercher une personne ou un service', demoNotice: 'Exemples de développement uniquement. Ces profils ne sont pas publiés.',
    demoBadge: 'DÉMO', emptyTitle: 'Aucun profil ne correspond',
    loading: 'Chargement des profils…', loadError: 'Les profils sont indisponibles pour le moment.',
    emptyDetail: 'Essayez une autre ville, catégorie ou recherche.', clearFilters: 'Effacer les filtres', close: 'Fermer',
    featured: 'Profils de la communauté',
    categories: { all: 'Tout', food: 'Cuisine et traiteur', barbers: 'Barbiers', beauty: 'Beauté',
      automotive: 'Automobile', professional: 'Services professionnels', other: 'Autres services' },
    filters: 'Filtres', categoryLabel: 'Catégorie', subcategoryLabel: 'Sous-catégorie',
    reset: 'Réinitialiser', showResults: 'Afficher les résultats',
    subcategories: { all: 'Tout', restaurants: 'Restaurants', home_cooks: 'Cuisine à domicile', catering: 'Traiteur',
      bakeries: 'Boulangeries', haircuts: 'Coupes de cheveux', beard_care: 'Soin de la barbe', braiding: 'Tresses',
      nails: 'Ongles', makeup: 'Maquillage', auto_repair: 'Réparation auto', detailing: 'Nettoyage auto',
      tax_accounting: 'Fiscalité et comptabilité', tax_services: 'Services fiscaux', legal: 'Services juridiques', consulting: 'Conseil',
      cleaning: 'Nettoyage', handyman: 'Bricolage', childcare: 'Garde d’enfants' },
    details: {
      'demo-ramsha': { name: 'Ramsha Corp', subcategory: 'Fiscalité et comptabilité', description: 'Préparation des impôts et comptabilité.', services: [{ name: 'Préparation des impôts' }, { name: 'Comptabilité' }] },
      'demo-barber': { name: 'Barbier indépendant', subcategory: 'Coupes de cheveux', description: 'Coupes de cheveux et entretien de la barbe.', services: [{ name: 'Coupes de cheveux' }, { name: 'Soin de la barbe' }] },
      'demo-cook': { name: 'Cuisinier à domicile', subcategory: 'Cuisine maison', description: 'Plats maison à emporter localement.', services: [{ name: 'Plats maison' }] },
      'demo-mechanic': { name: 'Mécanicien indépendant', subcategory: 'Réparation auto', description: 'Entretien et réparation automobile.', services: [{ name: 'Entretien courant' }, { name: 'Réparation auto' }] },
      'demo-braider': { name: 'Tresseuse', subcategory: 'Tresses', description: 'Coiffure tressée sur rendez-vous.', services: [{ name: 'Tresses' }] },
    },
    profile: { back: 'Retour', about: 'À propos', services: 'Services proposés', serviceArea: 'Zone desservie',
      gallery: 'Photos des produits et services', galleryImage: 'Photo',
      galleryUnavailable: 'Photo indisponible.',
      galleryPrevious: 'Photo précédente', galleryNext: 'Photo suivante',
      languages: 'Langues parlées', call: 'Appeler', whatsapp: 'WhatsApp', share: 'Partager', website: 'Site web',
      independentNotice: 'Profil indépendant. Boulio ne fournit pas ces services.', report: 'Signaler ce profil',
      reportUnavailable: 'Le signalement n’est pas encore disponible.',
      missingTitle: 'Profil introuvable', missingDetail: 'Ce profil n’est pas disponible.',
      languageNames: { ht: 'Créole haïtien', en: 'Anglais', fr: 'Français', es: 'Espagnol', pt: 'Portugais' } },
  },
  es: {
    heading: 'Comunidad', intro: 'Descubre comida, servicios y personas cerca de ti.', city: 'Ciudad', allCities: 'Todas las ciudades',
    search: 'Buscar personas o servicios', demoNotice: 'Ejemplos de desarrollo. Estos perfiles no están publicados.',
    demoBadge: 'DEMO', emptyTitle: 'No hay perfiles que coincidan',
    loading: 'Cargando perfiles…', loadError: 'Los perfiles no están disponibles ahora.',
    emptyDetail: 'Prueba otra ciudad, categoría o búsqueda.', clearFilters: 'Borrar filtros', close: 'Cerrar',
    featured: 'Perfiles de la comunidad',
    categories: { all: 'Todos', food: 'Comida y catering', barbers: 'Barberos', beauty: 'Belleza',
      automotive: 'Automotriz', professional: 'Servicios profesionales', other: 'Otros servicios' },
    filters: 'Filtros', categoryLabel: 'Categoría', subcategoryLabel: 'Subcategoría',
    reset: 'Restablecer', showResults: 'Mostrar resultados',
    subcategories: { all: 'Todos', restaurants: 'Restaurantes', home_cooks: 'Cocineros caseros', catering: 'Catering',
      bakeries: 'Panaderías', haircuts: 'Cortes de pelo', beard_care: 'Cuidado de barba', braiding: 'Trenzas',
      nails: 'Uñas', makeup: 'Maquillaje', auto_repair: 'Reparación de autos', detailing: 'Limpieza de autos',
      tax_accounting: 'Impuestos y contabilidad', tax_services: 'Servicios tributarios', legal: 'Servicios legales', consulting: 'Consultoría',
      cleaning: 'Limpieza', handyman: 'Reparaciones del hogar', childcare: 'Cuidado infantil' },
    details: {
      'demo-ramsha': { name: 'Ramsha Corp', subcategory: 'Impuestos y contabilidad', description: 'Preparación de impuestos y contabilidad.', services: [{ name: 'Preparación de impuestos' }, { name: 'Contabilidad' }] },
      'demo-barber': { name: 'Barbero independiente', subcategory: 'Cortes de pelo', description: 'Cortes de pelo y cuidado de barba.', services: [{ name: 'Cortes de pelo' }, { name: 'Cuidado de barba' }] },
      'demo-cook': { name: 'Cocinero casero', subcategory: 'Comida casera', description: 'Comida casera para recoger cerca.', services: [{ name: 'Comida casera' }] },
      'demo-mechanic': { name: 'Mecánico independiente', subcategory: 'Reparación de autos', description: 'Mantenimiento y reparación de autos.', services: [{ name: 'Mantenimiento' }, { name: 'Reparación de autos' }] },
      'demo-braider': { name: 'Trenzadora', subcategory: 'Trenzas', description: 'Trenzado de cabello con cita.', services: [{ name: 'Trenzado de cabello' }] },
    },
    profile: { back: 'Volver', about: 'Acerca de', services: 'Servicios ofrecidos', serviceArea: 'Área de servicio',
      gallery: 'Fotos de productos y servicios', galleryImage: 'Foto',
      galleryUnavailable: 'Foto no disponible.',
      galleryPrevious: 'Foto anterior', galleryNext: 'Foto siguiente',
      languages: 'Idiomas', call: 'Llamar', whatsapp: 'WhatsApp', share: 'Compartir', website: 'Sitio web',
      independentNotice: 'Perfil independiente. Boulio no presta estos servicios.', report: 'Reportar perfil',
      reportUnavailable: 'Los reportes aún no están disponibles.',
      missingTitle: 'Perfil no encontrado', missingDetail: 'Este perfil no está disponible.',
      languageNames: { ht: 'Criollo haitiano', en: 'Inglés', fr: 'Francés', es: 'Español', pt: 'Portugués' } },
  },
  pt: {
    heading: 'Comunidade', intro: 'Descubra comida, serviços e pessoas perto de você.', city: 'Cidade', allCities: 'Todas as cidades',
    search: 'Buscar pessoas ou serviços', demoNotice: 'Exemplos de desenvolvimento. Estes perfis não estão publicados.',
    demoBadge: 'DEMO', emptyTitle: 'Nenhum perfil corresponde aos filtros',
    loading: 'Carregando perfis…', loadError: 'Os perfis não estão disponíveis agora.',
    emptyDetail: 'Tente outra cidade, categoria ou busca.', clearFilters: 'Limpar filtros', close: 'Fechar',
    featured: 'Perfis da comunidade',
    categories: { all: 'Todos', food: 'Comida e buffet', barbers: 'Barbeiros', beauty: 'Beleza',
      automotive: 'Automotivo', professional: 'Serviços profissionais', other: 'Outros serviços' },
    filters: 'Filtros', categoryLabel: 'Categoria', subcategoryLabel: 'Subcategoria',
    reset: 'Redefinir', showResults: 'Mostrar resultados',
    subcategories: { all: 'Todos', restaurants: 'Restaurantes', home_cooks: 'Cozinheiros caseiros', catering: 'Buffet',
      bakeries: 'Padarias', haircuts: 'Cortes de cabelo', beard_care: 'Cuidados com a barba', braiding: 'Tranças',
      nails: 'Unhas', makeup: 'Maquiagem', auto_repair: 'Reparo automotivo', detailing: 'Estética automotiva',
      tax_accounting: 'Impostos e contabilidade', tax_services: 'Serviços fiscais', legal: 'Serviços jurídicos', consulting: 'Consultoria',
      cleaning: 'Limpeza', handyman: 'Reparos domésticos', childcare: 'Cuidados infantis' },
    details: {
      'demo-ramsha': { name: 'Ramsha Corp', subcategory: 'Impostos e contabilidade', description: 'Preparação de impostos e contabilidade.', services: [{ name: 'Preparação de impostos' }, { name: 'Contabilidade' }] },
      'demo-barber': { name: 'Barbeiro independente', subcategory: 'Cortes de cabelo', description: 'Cortes de cabelo e cuidados com a barba.', services: [{ name: 'Cortes de cabelo' }, { name: 'Cuidados com a barba' }] },
      'demo-cook': { name: 'Cozinheiro caseiro', subcategory: 'Comida caseira', description: 'Refeições caseiras para retirada local.', services: [{ name: 'Refeições caseiras' }] },
      'demo-mechanic': { name: 'Mecânico independente', subcategory: 'Reparo automotivo', description: 'Manutenção e reparo de carros.', services: [{ name: 'Manutenção de rotina' }, { name: 'Reparo automotivo' }] },
      'demo-braider': { name: 'Trancista', subcategory: 'Tranças', description: 'Tranças com agendamento.', services: [{ name: 'Tranças' }] },
    },
    profile: { back: 'Voltar', about: 'Sobre', services: 'Serviços oferecidos', serviceArea: 'Área de atendimento',
      gallery: 'Fotos de produtos e serviços', galleryImage: 'Foto',
      galleryUnavailable: 'Foto indisponível.',
      galleryPrevious: 'Foto anterior', galleryNext: 'Próxima foto',
      languages: 'Idiomas falados', call: 'Ligar', whatsapp: 'WhatsApp', share: 'Compartilhar', website: 'Site',
      independentNotice: 'Perfil independente. O Boulio não oferece esses serviços.', report: 'Denunciar perfil',
      reportUnavailable: 'Denúncias ainda não estão disponíveis.',
      missingTitle: 'Perfil não encontrado', missingDetail: 'Este perfil não está disponível.',
      languageNames: { ht: 'Crioulo haitiano', en: 'Inglês', fr: 'Francês', es: 'Espanhol', pt: 'Português' } },
  },
};

export function localizeCommunityProfile(profile: CommunityProfile, language: LanguageCode): CommunityProfile {
  return { ...profile, ...communityCopy[language].details[profile.id] };
}
