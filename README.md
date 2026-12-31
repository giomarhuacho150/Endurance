# Endurance · v0.9.0-beta.1

[Descargar desde GitHub Releases](https://github.com/giomarhuacho150/Endurance/releases) · [Reportar un problema](https://github.com/giomarhuacho150/Endurance/issues)

<a href="https://endurance-a87.pages.dev">
  <img src="https://img.shields.io/badge/Probar%20Versi%C3%B3n%20Web-Abrir%20en%20navegador-10b981?style=for-the-badge" alt="Probar Versión Web" />

</a>
Endurance registra el botín y los gastos de tus sesiones de Albion Online. En **Individual** puedes revisar Recolección, Pesca, objetos no comerciables, impuestos y saldo neto. En **ZvZ / CTA** el 100 % va al gremio por defecto. También puedes repartir por jugador y filtrar la auditoría con **Solo pendientes**.

Esta beta usa un perfil local nuevo. El historial de versiones anteriores queda en su ubicación original y no se importa automáticamente.

## Verifica la descarga

Descarga el instalador y `SHA256SUMS.txt` de la misma versión. En la carpeta de descarga, calcula el SHA-256 del archivo y compáralo con la línea de su nombre. Si no coincide, descarta el archivo.

| Sistema | Comando |
| --- | --- |
| Windows · PowerShell | `Get-FileHash .\Endurance_*-setup.exe -Algorithm SHA256` |
| Linux | `sha256sum --check --ignore-missing SHA256SUMS.txt` |
| macOS | `shasum -a 256 Endurance_*.dmg` |

## Windows 10 y 11 · x64

1. Ejecuta `Endurance_0.9.0-beta.1_x64-setup.exe`. Si SmartScreen muestra un aviso y confías en la descarga verificada, elige **Más información → Ejecutar de todas formas**.
2. Para la captura en vivo, instala [Npcap](https://npcap.com/#download) con **Install Npcap in WinPcap API-compatible Mode**. Reinicia Endurance y activa la detección.

En instalaciones limpias de Windows 11, **Control inteligente de aplicaciones** (Smart App Control) puede bloquear el ejecutable sin firma y sin opción de continuar. [Microsoft explica las limitaciones](https://support.microsoft.com/en-gb/windows/security/threat-malware-protection/smart-app-control-frequently-asked-questions). Si decides desactivarlo para todo el equipo, ve a **Seguridad de Windows → Control de aplicaciones y navegador → Configuración de Control inteligente de aplicaciones → Desactivado**. Microsoft Defender sigue activo.

## Linux · x86_64

Elige un formato y ejecuta el comando desde la carpeta que contiene la descarga.

| Formato | Instalación |
| --- | --- |
| AppImage | `chmod +x Endurance_*.AppImage && ./Endurance_*.AppImage` |
| Debian / Ubuntu | `sudo apt install ./Endurance_*.deb` |
| Fedora | `sudo dnf install ./Endurance_*.rpm` |

Para la captura necesitas `libpcap` (`libpcap0.8` en Debian y Ubuntu). En AppImage, pulsa **Autorizar esta sesión** en Detección en vivo. Con un paquete nativo, copia el comando `setcap` del Centro de Guías. Usa la ruta que muestra Endurance y reinicia la aplicación. No ejecutes la interfaz como root.

## macOS · Experimental · Looking for testers

1. Descarga el `.dmg` **aarch64** para Apple Silicon o **x64** para Intel. Ábrelo y arrastra Endurance a `/Applications`.
2. La beta no está firmada. Si Gatekeeper la bloquea, verifica el archivo y, solo si confías en él, quita la cuarentena en Terminal antes de abrir Endurance.

   ```sh
   xattr -dr com.apple.quarantine "/Applications/Endurance.app"
   ```

3. Para la captura pasiva, instala **ChmodBPF** desde el instalador de Wireshark o concede acceso temporal de lectura al grupo de administradores.

   ```sh
   sudo chgrp admin /dev/bpf* && sudo chmod g+r /dev/bpf*
   ```

Los paquetes se compilan en CI y aún no se han probado en un Mac físico. Cuéntanos en [GitHub](https://github.com/giomarhuacho150/Endurance/issues) o Discord si funcionan la captura y Móvil QR. Incluye tu chip y versión de macOS.

## Datos y código abierto

La captura es opcional y pasiva. Endurance escucha tráfico UDP de Albion sin modificar paquetes ni leer la memoria del juego. Guarda el historial en SQLite local. Móvil QR comparte la sesión en tu red local. Si el cortafuegos bloquea la conexión, permite `47920/tcp` solo en tu red privada.

Puedes revisar el [código de captura](src-tauri/src/capture) y los [cálculos de reparto](src-tauri/src/economy). El proyecto se distribuye bajo [GPL-3.0](LICENSE).

Para desarrollo local, instala Rust estable, Node.js 24, la versión de pnpm indicada en `package.json` y los requisitos de Tauri v2. Ejecuta `pnpm install --frozen-lockfile` y después `pnpm tauri dev`.
