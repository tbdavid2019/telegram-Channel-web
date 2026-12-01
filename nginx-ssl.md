# Nginx & SSL Configuration Guide

## 1. Nginx Configuration
To configure a new domain (e.g., `new.example.com`) to proxy to a local port (e.g., `3334`), create a new configuration file in `/etc/nginx/conf.d/`.

### template.conf
```nginx
server {
    server_name new.example.com;

    location / {
        proxy_pass http://127.0.0.1:3334; # Change port as needed
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "upgrade";
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
    }
}
```

### Apply Configuration
```bash
# Check syntax
sudo nginx -t

# Reload Nginx
sudo systemctl reload nginx
```

## 2. SSL Setup (Certbot)
Use `certbot` to automatically obtain an SSL certificate and configure HTTPS.

```bash
# syntax: sudo certbot --nginx -d [your_domain]
sudo certbot --nginx -d new.example.com
```

### Steps:
1.  Run the command.
2.  If prompted, enter your email (first time only) and agree to TOS.
3.  Certbot will ask if you want to redirect HTTP to HTTPS. Choose **2 (Redirect)** for better security.
4.  Certbot will verify ownership, generate the certificate, and update your Nginx config automatically.

## 3. Verification
```bash
# Check if HTTPS is working
curl -I https://new.example.com
```

## Troubleshooting
-   **Port Conflicts**: Ensure no other service is using port 80/443.
-   **Firewall**: Ensure ports 80 and 443 are open (`sudo ufw status`).
-   **Nginx Errors**: Check logs with `sudo tail -f /var/log/nginx/error.log`.

## 4. Cloudflare Real-IP & Crawler Rate Limiting
When proxied behind Cloudflare (`ANYCHANNEL=true`), `$remote_addr` is Cloudflare's edge IP. Restore the real client IP from `CF-Connecting-IP` and apply `limit_req` to deep pagination/post/date routes:

```nginx
# /etc/nginx/conf.d/00-cloudflare-realip.conf (http block)
# Cloudflare IPv4 ranges (verify latest at https://www.cloudflare.com/ips-v4)
set_real_ip_from 173.245.48.0/20;
set_real_ip_from 103.21.244.0/22;
set_real_ip_from 103.22.200.0/22;
set_real_ip_from 103.31.4.0/22;
set_real_ip_from 141.101.64.0/18;
set_real_ip_from 108.162.192.0/18;
set_real_ip_from 190.93.240.0/20;
set_real_ip_from 188.114.96.0/20;
set_real_ip_from 197.234.240.0/22;
set_real_ip_from 198.41.128.0/17;
set_real_ip_from 162.158.0.0/15;
set_real_ip_from 104.16.0.0/13;
set_real_ip_from 104.24.0.0/14;
set_real_ip_from 172.64.0.0/13;
set_real_ip_from 131.0.72.0/22;
real_ip_header CF-Connecting-IP;

limit_req_zone $binary_remote_addr zone=tg_general:10m rate=10r/s;
limit_req_zone $binary_remote_addr zone=tg_deep:10m rate=2r/s;
limit_req_status 429;
```

Then inside the `server` block (e.g. `/etc/nginx/sites-available/telegram.david888.com`):
```nginx
location ~* ^/([^/]+/)?(before|after|posts|date)/ {
    limit_req zone=tg_deep burst=10 nodelay;
    proxy_pass http://127.0.0.1:3335;
    proxy_set_header Host $host;
    proxy_set_header X-Real-IP $remote_addr;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;
}

location / {
    limit_req zone=tg_general burst=30 nodelay;
    proxy_pass http://127.0.0.1:3335;
    proxy_set_header Host $host;
    proxy_set_header X-Real-IP $remote_addr;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;
}
```
