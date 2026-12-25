import { CircleAlert, Info, Loader2, PlusCircle } from 'lucide-react';
import { useEffect, useState } from 'react';

import { Alert, AlertDescription } from '@/components/ui/alert.tsx';
import { Button } from '@/components/ui/button.tsx';
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from '@/components/ui/dialog.tsx';
import { Field, FieldGroup, FieldLabel } from '@/components/ui/field.tsx';
import { Input } from '@/components/ui/input.tsx';
import { Textarea } from '@/components/ui/textarea.tsx';
import { useKnowledgeBases } from '@/hooks/useKnowledgeBases';
import { useTranslation } from '@/i18n/useI18n.ts';

interface Props {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	onCreated?: (knowledgeBaseId: string) => void;
	/** Kept for callers; the local knowledge base needs no embedding credential. */
	onAddCredential?: () => void;
	credentialRefetchTrigger?: number;
}

/**
 * New knowledge base. Covey keeps knowledge bases on this computer and searches them with local
 * keyword retrieval (core asapi/knowledge.js), so there is no embedding model or chunker to pick.
 */
export function CreateKnowledgeBaseDialog({ open, onOpenChange, onCreated }: Props) {
	const { t } = useTranslation();
	const { create } = useKnowledgeBases({ enabled: false });
	const [name, setName] = useState('');
	const [description, setDescription] = useState('');
	const [submitting, setSubmitting] = useState(false);
	const [errorKey, setErrorKey] = useState<string | null>(null);

	useEffect(() => {
		if (!open) {
			setName('');
			setDescription('');
			setErrorKey(null);
			setSubmitting(false);
		}
	}, [open]);

	const handleSubmit = async () => {
		if (!name.trim()) {
			setErrorKey('dialog-knowledge-base-create.errors.nameRequired');
			return;
		}
		setErrorKey(null);
		setSubmitting(true);
		try {
			const knowledgeBaseId = await create({
				name: name.trim(),
				description: description.trim(),
				embedding_model_config: { type: 'local', credential_id: 'local', model: 'local-keyword', dimensions: 0, parameters: {} },
				chunker_config: { type: 'paragraph', parameters: {} },
			});
			onCreated?.(knowledgeBaseId);
			onOpenChange(false);
		} finally {
			setSubmitting(false);
		}
	};

	return (
		<Dialog open={open} onOpenChange={onOpenChange}>
			<DialogContent className="!w-[500px] !max-w-[500px]">
				<DialogHeader>
					<DialogTitle>{t('dialog-knowledge-base-create.title')}</DialogTitle>
					<DialogDescription>{t('dialog-knowledge-base-create.description')}</DialogDescription>
				</DialogHeader>
				<Alert>
					<Info className="size-4" />
					<AlertDescription>{t('knowledgeLocal.createNote')}</AlertDescription>
				</Alert>
				<FieldGroup>
					<Field>
						<FieldLabel>{t('dialog-knowledge-base-create.name.label')}</FieldLabel>
						<Input
							value={name}
							onChange={(e) => setName(e.target.value)}
							placeholder={t('dialog-knowledge-base-create.name.placeholder')}
							disabled={submitting}
							data-testid="kb-create-name"
						/>
					</Field>
					<Field>
						<FieldLabel>{t('dialog-knowledge-base-create.descriptionField.label')}</FieldLabel>
						<Textarea
							value={description}
							onChange={(e) => setDescription(e.target.value)}
							placeholder={t('dialog-knowledge-base-create.descriptionField.placeholder')}
							disabled={submitting}
							rows={3}
						/>
					</Field>
					{errorKey && <p className="text-destructive text-sm">{t(errorKey)}</p>}
				</FieldGroup>
				<DialogFooter>
					<Button variant="ghost" onClick={() => onOpenChange(false)} disabled={submitting}>
						<CircleAlert className="size-3.5" />
						{t('common.cancel')}
					</Button>
					<Button onClick={handleSubmit} disabled={submitting} data-testid="kb-create-submit">
						{submitting ? <Loader2 className="size-3.5 animate-spin" /> : <PlusCircle className="size-3.5" />}
						{submitting ? t('common.creating') : t('common.create')}
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}
