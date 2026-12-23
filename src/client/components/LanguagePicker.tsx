import { Select } from "./komponents/select";
import { isLanguage, languages, setLanguage, useI18n } from "../i18n";

export function LanguagePicker() {
  const { language, t } = useI18n();
  return <div className="language-picker">
    <Select className="h-9 min-w-0 ps-8 pe-2 text-sm" aria-label={t("界面语言")} value={language} onChange={event => {
      if (isLanguage(event.target.value)) setLanguage(event.target.value);
    }}>
      {Object.entries(languages).map(([value, label]) => <option key={value} value={value} lang={value}>{label}</option>)}
    </Select>
  </div>;
}
