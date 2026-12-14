# SWYPR

**Redescubre tu música. Una canción cada vez.**

[![Estado](https://img.shields.io/badge/Estado-Producto_finalizado-167D68)](https://alexlato18.github.io/swypr/)
![JavaScript](https://img.shields.io/badge/JavaScript-ES_Modules-26364A)
![Spotify](https://img.shields.io/badge/Spotify-Web_API-1DB954)
![Arquitectura](https://img.shields.io/badge/Arquitectura-Frontend-26364A)

[**Abrir SWYPR**](https://alexlato18.github.io/swypr/)

## Sobre el proyecto

SWYPR convierte la organización de playlists en una experiencia interactiva de decisiones rápidas. Su objetivo es reducir la fricción de revisar bibliotecas musicales extensas y facilitar el descubrimiento de nuevas canciones.

## Funcionalidades

| Módulo | Descripción |
| --- | --- |
| Limpieza | Escucha canciones y decide cuáles conservar, descartar o revisar más tarde. |
| Descubrimiento | Explora música para enriquecer tus playlists. |
| Reproducción | Integración con los controles de reproducción de Spotify. |
| Persistencia | Guarda el progreso de las sesiones en el navegador. |
| Autenticación | OAuth 2.0 con PKCE, sin almacenar un secreto de cliente en el frontend. |

## Arquitectura

```mermaid
flowchart LR
    A[Interfaz web] --> B[OAuth PKCE]
    B --> C[Spotify Web API]
    A <--> D[LocalStorage]
```

**Stack:** HTML5, CSS3, JavaScript, Spotify Web API y almacenamiento local.

## Ejecución

La aplicación es estática y puede alojarse en GitHub Pages. Para una instalación propia, sirve los archivos con un servidor HTTP, configura una aplicación en Spotify for Developers y registra la URI de redirección correspondiente. Algunas funciones dependen de los permisos de Spotify y del tipo de cuenta.

## Estado

**Producto finalizado · 100 % del alcance definido.** Versión 3, con mantenimiento y evolución futura.

---

Proyecto personal de **Alejandro Latorre López**.
