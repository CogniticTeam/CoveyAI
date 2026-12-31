import i18n from 'i18next';

/** Names the interface language to the account service, which writes its emails in it. The browser would name the system's. */
export const languageHeader = (): Record<string, string> => (i18n.language ? { 'accept-language': i18n.language } : {});
