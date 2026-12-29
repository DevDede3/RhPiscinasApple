# RH Piscinas: app de iPhone

O app abre o site `https://rhpiscinas.techdevs.com.br/` (endereço em `src/config.ts`).
Mudou o site, mudou o app: só é preciso montar de novo quando muda algo desta pasta.

Este projeto é só do iPhone. O do Android continua separado, e a chave dele não deve vir para cá.

## Montar no Codemagic
1. Todo o conteúdo desta pasta fica na raiz do repositório, com o `codemagic.yaml` solto na primeira página dele.
2. No Codemagic, abra o app, clique em **Start new build** e escolha **iPhone - teste (sem conta da Apple)**.
3. No fim, em **Artifacts**, ficam as fotos da tela e o `xcodebuild.log`.

O teste monta o app e abre num iPhone simulado. Ele não instala em iPhone de verdade:
para isso é preciso a conta de desenvolvedor da Apple e outro fluxo de montagem, assinado.

## Nunca colocar neste repositório
`config.php`, senhas, `debug.keystore`, `keystory` ou qualquer chave.
