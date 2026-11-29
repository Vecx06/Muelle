/** Textos de Launchpad, Spotlight y Pilas en los ocho idiomas de Muelle. */

export interface LauncherTexts {
  search: string;
  spotlightPlaceholder: string;
  topHit: string;
  applications: string;
  files: string;
  folders: string;
  calculator: string;
  web: string;
  searchWeb: (query: string) => string;
  application: string;
  open: string;
  openAsAdmin: string;
  reveal: string;
  copied: string;
  copyHint: string;
  noResults: string;
  openInExplorer: string;
  emptyFolder: string;
  editDone: string;
  today: string;
  yesterday: string;
}

const es: LauncherTexts = {
  search: "Buscar",
  spotlightPlaceholder: "Búsqueda de Spotlight",
  topHit: "Mejor resultado",
  applications: "Aplicaciones",
  files: "Documentos",
  folders: "Carpetas",
  calculator: "Calculadora",
  web: "Buscar en la web",
  searchWeb: (q) => `Buscar «${q}» en la web`,
  application: "Aplicación",
  open: "Abrir",
  openAsAdmin: "Abrir como administrador",
  reveal: "Mostrar en la carpeta",
  copied: "Copiado",
  copyHint: "↵ para copiar",
  noResults: "Sin resultados",
  openInExplorer: "Abrir en el Explorador",
  emptyFolder: "La carpeta está vacía",
  editDone: "Listo",
  today: "Hoy",
  yesterday: "Ayer",
};

const en: LauncherTexts = {
  search: "Search",
  spotlightPlaceholder: "Spotlight Search",
  topHit: "Top Hit",
  applications: "Applications",
  files: "Documents",
  folders: "Folders",
  calculator: "Calculator",
  web: "Search the web",
  searchWeb: (q) => `Search the web for “${q}”`,
  application: "Application",
  open: "Open",
  openAsAdmin: "Run as administrator",
  reveal: "Show in folder",
  copied: "Copied",
  copyHint: "↵ to copy",
  noResults: "No results",
  openInExplorer: "Open in File Explorer",
  emptyFolder: "This folder is empty",
  editDone: "Done",
  today: "Today",
  yesterday: "Yesterday",
};

const fr: LauncherTexts = {
  search: "Rechercher",
  spotlightPlaceholder: "Recherche Spotlight",
  topHit: "Meilleur résultat",
  applications: "Applications",
  files: "Documents",
  folders: "Dossiers",
  calculator: "Calculette",
  web: "Rechercher sur le Web",
  searchWeb: (q) => `Rechercher « ${q} » sur le Web`,
  application: "Application",
  open: "Ouvrir",
  openAsAdmin: "Exécuter en tant qu’administrateur",
  reveal: "Afficher dans le dossier",
  copied: "Copié",
  copyHint: "↵ pour copier",
  noResults: "Aucun résultat",
  openInExplorer: "Ouvrir dans l’Explorateur",
  emptyFolder: "Ce dossier est vide",
  editDone: "OK",
  today: "Aujourd’hui",
  yesterday: "Hier",
};

const pt: LauncherTexts = {
  search: "Buscar",
  spotlightPlaceholder: "Busca do Spotlight",
  topHit: "Melhor resultado",
  applications: "Aplicativos",
  files: "Documentos",
  folders: "Pastas",
  calculator: "Calculadora",
  web: "Buscar na web",
  searchWeb: (q) => `Buscar “${q}” na web`,
  application: "Aplicativo",
  open: "Abrir",
  openAsAdmin: "Executar como administrador",
  reveal: "Mostrar na pasta",
  copied: "Copiado",
  copyHint: "↵ para copiar",
  noResults: "Nenhum resultado",
  openInExplorer: "Abrir no Explorador",
  emptyFolder: "A pasta está vazia",
  editDone: "OK",
  today: "Hoje",
  yesterday: "Ontem",
};

const zh: LauncherTexts = {
  search: "搜索",
  spotlightPlaceholder: "聚焦搜索",
  topHit: "最佳匹配",
  applications: "应用程序",
  files: "文稿",
  folders: "文件夹",
  calculator: "计算器",
  web: "在网上搜索",
  searchWeb: (q) => `在网上搜索“${q}”`,
  application: "应用程序",
  open: "打开",
  openAsAdmin: "以管理员身份运行",
  reveal: "在文件夹中显示",
  copied: "已拷贝",
  copyHint: "↵ 拷贝",
  noResults: "无结果",
  openInExplorer: "在文件资源管理器中打开",
  emptyFolder: "此文件夹为空",
  editDone: "完成",
  today: "今天",
  yesterday: "昨天",
};

const hi: LauncherTexts = {
  search: "खोजें",
  spotlightPlaceholder: "Spotlight खोज",
  topHit: "सर्वश्रेष्ठ परिणाम",
  applications: "ऐप्लिकेशन",
  files: "दस्तावेज़",
  folders: "फ़ोल्डर",
  calculator: "कैलकुलेटर",
  web: "वेब पर खोजें",
  searchWeb: (q) => `वेब पर “${q}” खोजें`,
  application: "ऐप्लिकेशन",
  open: "खोलें",
  openAsAdmin: "व्यवस्थापक के रूप में चलाएँ",
  reveal: "फ़ोल्डर में दिखाएँ",
  copied: "कॉपी किया गया",
  copyHint: "↵ कॉपी करने के लिए",
  noResults: "कोई परिणाम नहीं",
  openInExplorer: "फ़ाइल एक्सप्लोरर में खोलें",
  emptyFolder: "यह फ़ोल्डर खाली है",
  editDone: "हो गया",
  today: "आज",
  yesterday: "कल",
};

const ar: LauncherTexts = {
  search: "بحث",
  spotlightPlaceholder: "بحث Spotlight",
  topHit: "أفضل نتيجة",
  applications: "التطبيقات",
  files: "المستندات",
  folders: "المجلدات",
  calculator: "الآلة الحاسبة",
  web: "البحث في الويب",
  searchWeb: (q) => `البحث عن «${q}» في الويب`,
  application: "تطبيق",
  open: "فتح",
  openAsAdmin: "تشغيل كمسؤول",
  reveal: "إظهار في المجلد",
  copied: "تم النسخ",
  copyHint: "↵ للنسخ",
  noResults: "لا توجد نتائج",
  openInExplorer: "فتح في مستكشف الملفات",
  emptyFolder: "هذا المجلد فارغ",
  editDone: "تم",
  today: "اليوم",
  yesterday: "أمس",
};

const bn: LauncherTexts = {
  search: "অনুসন্ধান",
  spotlightPlaceholder: "Spotlight অনুসন্ধান",
  topHit: "সেরা ফলাফল",
  applications: "অ্যাপ্লিকেশন",
  files: "নথি",
  folders: "ফোল্ডার",
  calculator: "ক্যালকুলেটর",
  web: "ওয়েবে খুঁজুন",
  searchWeb: (q) => `ওয়েবে “${q}” খুঁজুন`,
  application: "অ্যাপ্লিকেশন",
  open: "খুলুন",
  openAsAdmin: "প্রশাসক হিসেবে চালান",
  reveal: "ফোল্ডারে দেখান",
  copied: "কপি করা হয়েছে",
  copyHint: "↵ কপি করতে",
  noResults: "কোনো ফলাফল নেই",
  openInExplorer: "ফাইল এক্সপ্লোরারে খুলুন",
  emptyFolder: "এই ফোল্ডারটি খালি",
  editDone: "সম্পন্ন",
  today: "আজ",
  yesterday: "গতকাল",
};

const TEXTS: Record<string, LauncherTexts> = { es, en, fr, pt, zh, hi, ar, bn };

/** `language` es la preferencia de Muelle ("auto", "es", …) o una etiqueta BCP 47. */
export function launcherTexts(language: string, system: string): LauncherTexts {
  const chosen = language === "auto" || !language ? system : language;
  const primary = chosen.toLowerCase().split(/[-_]/)[0];
  return TEXTS[primary] ?? en;
}

export function isRtl(language: string, system: string): boolean {
  const chosen = language === "auto" || !language ? system : language;
  return chosen.toLowerCase().startsWith("ar");
}
