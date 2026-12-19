'use client';

import { OperationalTable, type TableOrdering } from '@/components/operational-table';
import { Table, TableBody, TableCaption, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import {
  clientRegistryPrimaryPhone,
  clientRegistrySearchText,
  clientRegistryTaxId,
  formatClientRegistryDueDate,
  formatClientTaxId,
  type ClientRegistryRecord,
} from '@/lib/client-registry';
import { formatBrazilianPhone } from '@/lib/phone';

function MissingValue() {
  return <span className="client-registry-empty" aria-label="Não informado">—</span>;
}

export function ClientRegistryTable<Row extends ClientRegistryRecord>({ rows, ordering, emptyMessage, onOpen }: {
  rows: Row[];
  ordering: TableOrdering<Row>[];
  emptyMessage: string;
  onOpen: (client: Row) => void;
}) {
  return <OperationalTable
    rows={rows}
    ordering={ordering}
    searchLabel="Pesquisar por nome, ID, CPF/CNPJ, telefone ou e-mail"
    searchText={clientRegistrySearchText}
  >
    {(visible, filteredBySearch) => <>
      <Table className="client-registry-table" aria-label="Cadastro de clientes">
        <TableCaption className="sr-only">Clientes cadastrados. Selecione uma linha para abrir o cadastro completo.</TableCaption>
        <colgroup>
          <col className="client-registry-col-id" />
          <col className="client-registry-col-name" />
          <col className="client-registry-col-tax" />
          <col className="client-registry-col-phone" />
          <col className="client-registry-col-email" />
          <col className="client-registry-col-due" />
        </colgroup>
        <TableHeader>
          <TableRow>
            <TableHead scope="col">ID</TableHead>
            <TableHead scope="col">Nome do cliente</TableHead>
            <TableHead scope="col">CPF/CNPJ</TableHead>
            <TableHead scope="col">Telefone principal</TableHead>
            <TableHead scope="col">E-mail</TableHead>
            <TableHead scope="col">Vencimento</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>{visible.map(client => {
          const taxId = formatClientTaxId(clientRegistryTaxId(client));
          const phone = formatBrazilianPhone(clientRegistryPrimaryPhone(client));
          const email = client.email?.trim() ?? '';
          const dueDate = formatClientRegistryDueDate(client.dueDate);
          const open = () => onOpen(client);
          return <TableRow key={client.id} className="client-registry-row" onClick={open}>
            <TableCell className="client-registry-id" data-label="ID">{client.id}</TableCell>
            <TableCell data-label="Nome do cliente">
              <button
                type="button"
                className="client-registry-name"
                aria-label={`Abrir cadastro de ${client.name}, ID ${client.id}`}
                title={client.name}
                onClick={event => {
                  event.stopPropagation();
                  open();
                }}
              >{client.name}</button>
            </TableCell>
            <TableCell data-label="CPF/CNPJ" title={taxId || undefined}>{taxId || <MissingValue />}</TableCell>
            <TableCell data-label="Telefone principal" title={phone || undefined}>{phone || <MissingValue />}</TableCell>
            <TableCell data-label="E-mail" title={email || undefined}>{email || <MissingValue />}</TableCell>
            <TableCell data-label="Vencimento">
              {dueDate ? <time dateTime={client.dueDate}>{dueDate}</time> : <MissingValue />}
            </TableCell>
          </TableRow>;
        })}</TableBody>
      </Table>
      {!visible.length && <output className="client-registry-empty-state">
        {filteredBySearch ? 'Nenhum cliente encontrado.' : emptyMessage}
      </output>}
    </>}
  </OperationalTable>;
}
