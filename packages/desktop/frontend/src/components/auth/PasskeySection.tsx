/** Account settings → Passkeys: list, add (browser hand-off) and remove. */
import {KeyRound,Loader2,Trash2} from 'lucide-react';
import {useCallback,useEffect,useState} from 'react';

import {PasskeyAddDialog} from './PasskeyPrompt';
import {Row} from '@/components/dialog/settings/shared';
import {Button} from '@/components/ui/button';
import {Dialog,DialogContent,DialogDescription,DialogFooter,DialogHeader,DialogTitle} from '@/components/ui/dialog';
import { formatLocale } from '@/i18n';
import {useTranslation} from '@/i18n/useI18n';
import {AuthFlowError} from '@/lib/authFlow';
import {listPasskeys,removePasskey,type PasskeySummary} from '@/lib/passkeys';

const INPUT='h-8 w-full rounded-lg border border-input bg-muted px-3 text-sm outline-none placeholder:text-muted-foreground focus:ring-2 focus:ring-ring';

export function PasskeySection(){
 const{t,i18n}=useTranslation();const copy=(key:string,values?:Record<string,unknown>)=>t(`authFlow.passkey.${key}`,values);
 const[keys,setKeys]=useState<PasskeySummary[]|null>(null),[loadError,setLoadError]=useState(false);
 const[adding,setAdding]=useState(false),[removing,setRemoving]=useState<PasskeySummary|null>(null);
 const[password,setPassword]=useState(''),[needPassword,setNeedPassword]=useState(false),[busy,setBusy]=useState(false),[removeError,setRemoveError]=useState<string|null>(null);
 const date=(value:string|null)=>value?new Intl.DateTimeFormat(formatLocale(i18n.language),{dateStyle:'medium'}).format(new Date(value)):'';

 const load=useCallback((signal?:AbortSignal)=>{
  setLoadError(false);
  listPasskeys(signal).then(list=>{if(!signal?.aborted)setKeys(list);}).catch(()=>{if(!signal?.aborted)setLoadError(true);});
 },[]);
 useEffect(()=>{const controller=new AbortController();load(controller.signal);return()=>controller.abort();},[load]);

 const closeRemove=()=>{if(busy)return;setRemoving(null);setPassword('');setNeedPassword(false);setRemoveError(null);};
 const confirmRemove=async()=>{
  if(!removing)return;setBusy(true);setRemoveError(null);
  try{await removePasskey(removing.id,needPassword?password:undefined);setBusy(false);setRemoving(null);setPassword('');setNeedPassword(false);load();}
  catch(error){
   const code=error instanceof AuthFlowError?error.code:'request_failed';
   if(code==='wrong_password'){if(needPassword)setRemoveError(copy('errorPassword'));setNeedPassword(true);}
   else setRemoveError(copy('errorFailed'));
   setBusy(false);
  }
 };

 return <>
  {/* Wrapped so the row draws no line of its own when no keys follow. */}
  <div className="border-b border-border last:border-b-0"><Row title={copy('manageTitle')} description={copy('manageDescription')}>
   <Button type="button" variant="outline" size="sm" onClick={()=>setAdding(true)} disabled={keys!==null&&keys.length>=10}>{copy('add')}</Button>
  </Row></div>
  {(loadError||!!keys?.length)&&<div data-testid="passkey-list">
   {loadError&&<div className="flex min-h-11 items-center justify-between gap-4 text-xs"><span className="text-destructive">{copy('errorLoad')}</span><Button type="button" variant="secondary" size="sm" className="rounded-lg text-xs" onClick={()=>load()}>{copy('retry')}</Button></div>}
   {keys?.map(key=><div key={key.id} className="flex min-h-11 items-center gap-3 border-b border-border py-2.5 last:border-b-0">
    <KeyRound className="size-[18px] shrink-0 text-muted-foreground" aria-hidden="true"/>
    <span className="min-w-0 flex-1">
     <span className="block truncate text-sm">{key.label}</span>
     <span className="mt-0.5 block text-xs text-muted-foreground">{copy('created',{date:date(key.created_at)})}{' · '}{key.last_used_at?copy('lastUsed',{date:date(key.last_used_at)}):copy('neverUsed')}</span>
    </span>
    <Button type="button" variant="ghost" size="icon" className="size-8 shrink-0 text-muted-foreground hover:text-destructive" aria-label={copy('remove')} tooltip={copy('remove')} onClick={()=>setRemoving(key)}>
     <Trash2 className="size-4"/>
    </Button>
   </div>)}
  </div>}
  <PasskeyAddDialog open={adding} onClose={()=>setAdding(false)} onAdded={()=>load()}/>
  <Dialog open={!!removing} onOpenChange={open=>{if(!open)closeRemove();}}>
   <DialogContent showCloseButton={false}>
    <DialogHeader>
     <DialogTitle>{copy('removeTitle')}</DialogTitle>
     <DialogDescription>{needPassword?copy('removePassword'):copy('removeDescription',{name:removing?.label??''})}</DialogDescription>
    </DialogHeader>
    {needPassword&&<form id="passkey-remove" onSubmit={event=>{event.preventDefault();if(password)void confirmRemove();}}>
     <input type="password" className={INPUT} value={password} onChange={event=>setPassword(event.target.value)} autoComplete="current-password" placeholder={copy('password')} aria-label={copy('password')} autoFocus/>
    </form>}
    {removeError&&<p role="alert" className="text-xs text-destructive">{removeError}</p>}
    <DialogFooter>
     <Button type="button" variant="outline" disabled={busy} onClick={closeRemove}>{t('common.cancel')}</Button>
     <Button type="button" variant="destructive" disabled={busy||(needPassword&&!password)} onClick={()=>void confirmRemove()}>
      {busy&&<Loader2 className="size-4 animate-spin"/>}{copy('remove')}
     </Button>
    </DialogFooter>
   </DialogContent>
  </Dialog>
 </>;
}
