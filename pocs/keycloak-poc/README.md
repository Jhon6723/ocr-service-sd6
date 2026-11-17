# PoC de Keycloak para autenticación de OCR

Este PoC valida la autenticación entre servicios con **Keycloak 26.8.2**, **OAuth 2.0 Client Credentials**, **NestJS 11** y **`jose`**. Las pruebas se ejecutaron en Windows con PowerShell, Docker Desktop y Node.js 20.19.3.

Paperless-ngx autentica a los usuarios finales. El plugin y la ACL se autentican ante el servicio que llaman con sus propias credenciales. El campo `external_reference` viaja en el payload para trazabilidad del legado. Las decisiones de acceso se basan en el JWT.

## Configuración del realm

Realm: `paperless-ocr`.

| Cliente confidencial | Servicio destino | Audience requerida | Scope requerido |
| --- | --- | --- | --- |
| `paperless-plugin` | ACL | `acl-api` | `acl` |
| `acl-service` | API OCR | `ocr-api` | `ocr` |

Ambos clientes tienen **Client authentication** y **Service accounts roles** habilitados. **Standard flow** y **Direct access grants** están deshabilitados. Cada cliente tiene su scope asignado como **Default** y un mapper de audience en su scope dedicado.

`realm-export.json` se obtuvo desde **Realm settings → Action → Partial export**, con **Export clients** activado. Keycloak enmascara los secretos en ese archivo. Después de importar el realm, se regeneran los secretos en la instancia local.

## Reproducir el PoC

Ejecutar los comandos desde `pocs\keycloak-poc`. Usar nombres de contenedor disponibles y esperar a que los logs muestren `Listening on:` antes de consultar cada instancia.

### 1. Importar el realm para las pruebas de NestJS

El PoC de NestJS espera el issuer `http://localhost:8081/realms/paperless-ocr`. Para reproducirlo desde cero, iniciar Keycloak en el puerto `8081` con el JSON exportado:

```powershell
$realmFile = (Resolve-Path .\realm-export.json).Path

docker run -d --name ocr-keycloak-spike `
  -p 127.0.0.1:8081:8080 `
  -e KC_BOOTSTRAP_ADMIN_USERNAME=admin `
  -e KC_BOOTSTRAP_ADMIN_PASSWORD=local-spike-admin `
  --mount "type=bind,source=$realmFile,target=/opt/keycloak/data/import/paperless-ocr-realm.json,readonly" `
  quay.io/keycloak/keycloak:26.8.2 start-dev --import-realm

docker logs -f ocr-keycloak-spike
```

Pulsar `Ctrl+C` para salir del seguimiento de logs. Abrir la [consola local](http://localhost:8081/admin/) con las credenciales de prueba del comando. En el realm `paperless-ocr`, ir a **Clients → Credentials → Regenerate** para `paperless-plugin` y `acl-service`. Usar el secreto de cada cliente cuando PowerShell lo solicite.

### 2. Arrancar NestJS

En una ventana de PowerShell:

```powershell
npm ci
npm run build
npm run start
```

Dejar NestJS corriendo en `http://localhost:3000`. Las rutas protegidas son `GET /acl/check` y `GET /ocr/check`.

### 3. Solicitar tokens e inspeccionar los claims

En otra ventana de PowerShell, consultar el descubrimiento OIDC y guardar los tokens en variables:

```powershell
$oidc = Invoke-RestMethod 'http://localhost:8081/realms/paperless-ocr/.well-known/openid-configuration'
$oidc | Select-Object issuer, token_endpoint, jwks_uri | Format-List

function Request-SpikeToken($clientId) {
    $secret = Read-Host "Client secret de $clientId" -AsSecureString
    $credential = [pscredential]::new($clientId, $secret)
    $response = Invoke-RestMethod -Method Post -Uri $oidc.token_endpoint `
        -ContentType 'application/x-www-form-urlencoded' `
        -Body @{
            grant_type    = 'client_credentials'
            client_id     = $clientId
            client_secret = $credential.GetNetworkCredential().Password
        } -ErrorAction Stop

    $response.access_token
}

function Show-SpikeClaims($clientId, $token) {
    $payload = $token.Split('.')[1].Replace('-', '+').Replace('_', '/')
    $payload = $payload.PadRight($payload.Length + (4 - $payload.Length % 4) % 4, '=')
    $claims = [System.Text.Encoding]::UTF8.GetString(
        [Convert]::FromBase64String($payload)
    ) | ConvertFrom-Json

    [pscustomobject]@{
        client = $clientId
        iss    = $claims.iss
        aud    = $claims.aud -join ', '
        scope  = $claims.scope
        exp    = $claims.exp
    }
}

$pluginToken = Request-SpikeToken 'paperless-plugin'
$aclToken = Request-SpikeToken 'acl-service'

Show-SpikeClaims 'paperless-plugin' $pluginToken | Format-List
Show-SpikeClaims 'acl-service' $aclToken | Format-List
```

La función muestra los claims para inspección. NestJS verifica la firma con las claves públicas del JWKS, limita el algoritmo a `RS256`, valida `iss` y `aud`, exige un `exp` vigente y comprueba que `scope` incluya el permiso exacto de la ruta.

### 4. Probar el acceso por servicio

Con tokens vigentes, ejecutar:

```powershell
curl.exe -sS -o NUL -w "Plugin -> ACL: %{http_code}\n" -H "Authorization: Bearer $pluginToken" http://localhost:3000/acl/check
curl.exe -sS -o NUL -w "ACL -> OCR: %{http_code}\n" -H "Authorization: Bearer $aclToken" http://localhost:3000/ocr/check
curl.exe -sS -o NUL -w "Plugin -> OCR: %{http_code}\n" -H "Authorization: Bearer $pluginToken" http://localhost:3000/ocr/check
curl.exe -sS -o NUL -w "ACL -> ACL: %{http_code}\n" -H "Authorization: Bearer $aclToken" http://localhost:3000/acl/check
```

Salida observada:

```text
Plugin -> ACL: 200
ACL -> OCR: 200
Plugin -> OCR: 401
ACL -> ACL: 401
```

### 5. Reproducir las pruebas negativas

| Prueba | Cómo reproducirla | Resultado observado |
| --- | --- | --- |
| Scope faltante | Quitar temporalmente la asignación de `acl` en `paperless-plugin`, conservar el mapper `acl-api`, emitir un token nuevo y llamar a `/acl/check`. Reasignar `acl` como **Default** y emitir otro token para confirmar la restauración. | `403 Required scope is missing` → `200` |
| Expiración | Llamar a `/acl/check` con un token válido. Después de la hora indicada por `exp`, volver a enviar ese mismo token. | `200` → `401` |
| Firma RS256 | Llamar a `/acl/check` con un token nuevo. En una copia local, cambiar el primer carácter del tercer segmento del JWT por un carácter Base64URL distinto y repetir la petición. | Firma original `200`, firma alterada `401` |
| Issuer | En `src/app.controller.ts`, cambiar temporalmente el issuer esperado dentro de `jwtVerify` a `` `${issuer}-invalid` `` y conservar la URL del JWKS. Reiniciar NestJS y probar con un token vigente. Restaurar `issuer`, reiniciar y repetir la petición con un token vigente. | Issuer incorrecto `401`, issuer restaurado `200` |

En la prueba de scope faltante, el token conservó `aud: acl-api, account` y `scope: email profile`. La respuesta observada fue:

```json
{"message":"Required scope is missing","error":"Forbidden","statusCode":403}
```

## Verificar la importación en una instancia limpia

La validación HTTP de NestJS se realizó con el realm original en `8081`. Para comprobar que el archivo exportado podía reproducir la configuración, se importó el mismo realm en un segundo contenedor en `8082`.

```powershell
$realmFile = (Resolve-Path .\realm-export.json).Path

docker run -d --name ocr-keycloak-import-check `
  -p 127.0.0.1:8082:8080 `
  -e KC_BOOTSTRAP_ADMIN_USERNAME=admin `
  -e KC_BOOTSTRAP_ADMIN_PASSWORD=local-spike-admin `
  --mount "type=bind,source=$realmFile,target=/opt/keycloak/data/import/paperless-ocr-realm.json,readonly" `
  quay.io/keycloak/keycloak:26.8.2 start-dev --import-realm

docker logs -f ocr-keycloak-import-check
```

Fragmentos observados en el log:

```text
Realm 'paperless-ocr' imported
Import finished successfully
```

En la [consola del segundo contenedor](http://localhost:8082/admin/), regenerar el secreto de cada cliente. Luego, en la misma sesión de PowerShell donde se definieron las funciones, solicitar tokens al contenedor importado:

```powershell
$originalOidc = $oidc

try {
    $oidc = Invoke-RestMethod 'http://localhost:8082/realms/paperless-ocr/.well-known/openid-configuration' -ErrorAction Stop

    $importedPluginToken = Request-SpikeToken 'paperless-plugin'
    $importedAclToken = Request-SpikeToken 'acl-service'

    Show-SpikeClaims 'paperless-plugin' $importedPluginToken | Format-List
    Show-SpikeClaims 'acl-service' $importedAclToken | Format-List
} finally {
    $oidc = $originalOidc
}
```

Ambos tokens importados mostraron `iss: http://localhost:8082/realms/paperless-ocr`.

| Cliente importado | `aud` observado | `scope` observado |
| --- | --- | --- |
| `paperless-plugin` | `acl-api` | `email acl profile` |
| `acl-service` | `ocr-api` | `email ocr profile` |

La evidencia del PoC conserva los códigos HTTP y los claims seleccionados. Los secretos de los clientes y los JWT completos se manejan localmente.
