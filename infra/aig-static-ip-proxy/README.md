# Proxy de IP fija para AIG

> **Estado (29-dic-2026): pasos 1-7 ya hechos y probados en vivo.** La
> instancia `aig-static-ip-proxy` existe con IP estática **`13.219.121.21`**
> (esta es la IP que se le da a Wilber/AIG para el whitelist). nginx y
> certbot instalados, firewall con 80/443/22 abierto, config interina (HTTP,
> sin TLS todavía) escrita y probada: sin el header `X-Proxy-Secret` nginx
> bloquea con 403 propio; con el header correcto, la petición sí llega hasta
> `middleware-preproduccion.portalaig.com` (se confirmó por los headers de
> CloudFront de AIG en la respuesta) — AIG todavía responde 403 porque esta
> IP no está whitelisteada de su lado aún, eso es lo esperado hasta que
> activen el acceso. `AIG_PROXY_SECRET` ya está cargado en Vercel
> (Preview/staging y Production). **Falta:** acceso al DNS de
> `deltaseguros.com.ec` para el registro `A` del subdominio (paso 3,
> pendiente de que se lo den a David) y correr certbot (paso 6) una vez
> resuelva — recién ahí se cambia `AIG_BASE_URL` en Vercel (paso 8).

AIG exige whitelistear la IP de origen de los servidores que consumen su API
(correo de Wilber Íñiguez, 29-dic-2026). Vercel no da IP de salida fija en
los planes Hobby/Pro normales — la opción nativa de Vercel ("Static IPs",
add-on de Pro) cuesta ≈ $120/mes ($20 Pro + $100 del add-on). Esta carpeta
monta la alternativa barata: un servidor mínimo en AWS Lightsail con IP
estática propia (≈ $5/mes) que hace de intermediario.

```
Vercel (Next.js, aig-http.ts) → https://<dominio-proxy> (IP fija) → AIG
```

Cambia `AIG_BASE_URL` en Vercel para que apunte a este proxy en vez de
directo a AIG. El resto del código (`aig-http.ts`) no cambia: arma la misma
URL (`/frontend/web/index.php?r=...`), el proxy solo reenvía.

## 1 · Crear la instancia (AWS Lightsail)

1. [Consola de Lightsail](https://lightsail.aws.amazon.com/) → **Create instance**.
2. Plataforma: Linux/Unix → imagen **Ubuntu 24.04 LTS** (blueprint "OS Only").
3. Plan: el más chico con IPv4 pública (≈ $5/mes, 2 vCPU/0.5GB o el "nano" disponible).
4. Nombre: `aig-static-ip-proxy`. Create.

## 2 · IP estática

1. En la instancia creada → pestaña **Networking** → **Create static IP**.
2. Attach a la instancia `aig-static-ip-proxy`.
3. Esta es la IP que se le manda a Wilber (AIG) para el whitelist — anótala.

## 3 · DNS

Crea un registro `A` en el DNS de `deltaseguros.com.ec` apuntando esa IP
estática a un subdominio, ej. `aig-proxy.deltaseguros.com.ec`.

## 4 · Instalar nginx + certbot

Conéctate por SSH (botón "Connect" en la consola de Lightsail) y corre:

```bash
sudo apt update && sudo apt install -y nginx certbot python3-certbot-nginx
```

Abre el firewall de Lightsail (pestaña **Networking** de la instancia) para
los puertos **80** y **443** (TCP), además del 22 (SSH) que ya viene abierto.

## 5 · Configurar el proxy

```bash
sudo nano /etc/nginx/sites-available/aig-proxy
```

Pega el contenido de `nginx.conf.template` (de esta carpeta) reemplazando:
- `__PROXY_DOMAIN__` → `aig-proxy.deltaseguros.com.ec` (o el subdominio que elegiste)
- `__PROXY_SECRET__` → genera un valor random largo, ej. `openssl rand -hex 32`
- `__AIG_UPSTREAM__` → `middleware-preproduccion.portalaig.com` (cambiar cuando AIG dé la URL de producción)

```bash
sudo ln -s /etc/nginx/sites-available/aig-proxy /etc/nginx/sites-enabled/
sudo nginx -t   # valida sintaxis antes de recargar
sudo systemctl reload nginx
```

## 6 · Certificado TLS

```bash
sudo certbot --nginx -d aig-proxy.deltaseguros.com.ec
```

Certbot edita el archivo y agrega las líneas `ssl_certificate` automáticamente,
y configura la renovación automática (systemd timer, ya viene con el paquete).

## 7 · Probar el proxy solo

```bash
curl -i -H "X-Proxy-Secret: <el valor que pusiste en __PROXY_SECRET__>" \
  "https://aig-proxy.deltaseguros.com.ec/frontend/web/index.php?r=ws-broker/generar-token-por-correo&correoUsuario=info@deltaseguros.com.ec"
```

Sin el header (o con uno incorrecto) debe responder `403`. Con el header
correcto, la respuesta debe ser la misma que si le pegaras directo a AIG
(token, error de AIG, lo que sea — el proxy no interpreta nada, solo reenvía).

## 8 · Conectar con la app

En Vercel (Project Settings → Environment Variables), para **Preview
(staging)** y **Production**:

- `AIG_BASE_URL` → `https://aig-proxy.deltaseguros.com.ec`
- `AIG_PROXY_SECRET` → el mismo valor random del paso 5

Redeploy. Desde ahí, toda llamada de `aig-http.ts` sale por este proxy, con
la IP fija de la instancia de Lightsail como origen.

## Mantenimiento

- **Actualizaciones de seguridad:** `sudo apt update && sudo apt upgrade -y`
  cada cierto tiempo (Ubuntu Pro/unattended-upgrades si se quiere automatizar).
- **Renovación del certificado:** automática por certbot, no requiere acción.
- **Si Lightsail cambia de IP** (no debería, al estar la IP estática
  attacheada): avisar a AIG del nuevo valor antes de que corte el acceso.
- **Costo:** ≈ $5/mes de la instancia. La IP estática es gratis mientras esté
  pegada a una instancia corriendo.
