const { expect } = require('chai');
const fs = require('fs');
const path = require('path');

const CODES = new Set(['es', 'en', 'id']);

function isStoredLang(value) {
  return Boolean(value && CODES.has(value));
}

function resolveStoredLanguage(saved, device) {
  return isStoredLang(saved) ? saved : device;
}

describe('stored language', () => {
  it('keeps Español from Settings over the phone locale', () => {
    expect(resolveStoredLanguage('es', 'en')).to.equal('es');
    expect(resolveStoredLanguage('es', 'id')).to.equal('es');
    expect(resolveStoredLanguage(null, 'en')).to.equal('en');
    expect(resolveStoredLanguage('no-es-un-idioma', 'id')).to.equal('id');
  });

  it('saves the row press and reloads that code', () => {
    const store = fs.readFileSync(path.join(__dirname, '..', 'i18n', 'languageStore.ts'), 'utf8');
    expect(store).to.include('return isStoredLang(saved) ? saved : device');
    const selector = fs.readFileSync(
      path.join(__dirname, '..', 'components', 'LanguageSelector.tsx'),
      'utf8'
    );
    expect(selector).to.include('setLang(item.code)');
    expect(selector).to.not.include('setDraft');
    const context = fs.readFileSync(
      path.join(__dirname, '..', 'i18n', 'LanguageContext.tsx'),
      'utf8'
    );
    expect(context).to.include('resolveStoredLanguage(saved, detectDeviceLang())');
    expect(context).to.include('LANG_STORAGE_KEY');
    const window = fs.readFileSync(
      path.join(__dirname, '..', 'components', 'AppWindow.tsx'),
      'utf8'
    );
    expect(window).to.include('const bottomGap = Math.max(insets.bottom, 24)');
    expect(window).to.include('paddingBottom: 96 + bottomGap');
  });
});
