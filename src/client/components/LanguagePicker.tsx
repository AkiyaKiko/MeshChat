import { ChevronDown, Languages } from "lucide-react";
import { isLanguage, languages, setLanguage, useI18n } from "../i18n";

export function LanguagePicker() {
  const { language, t } = useI18n();
  return <div className="language-picker">
    <Languages size={16} aria-hidden="true" />
    <select aria-label={t("界面语言")} value={language} onChange={event => {
      if (isLanguage(event.target.value)) setLanguage(event.target.value);
    }}>
      {Object.entries(languages).map(([value, label]) => <option key={value} value={value} lang={value}>{label}</option>)}
    </select>
    <ChevronDown className="language-chevron" size={13} aria-hidden="true" />
  </div>;
}
