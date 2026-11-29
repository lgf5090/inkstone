import oracle from '../../assets/webssh/providers/oracle.svg?url'
import aws from '../../assets/webssh/providers/aws.svg?url'
import azure from '../../assets/webssh/providers/azure.svg?url'
import huawei from '../../assets/webssh/providers/huawei.svg?url'
import tencent from '../../assets/webssh/providers/tencent.svg?url'
import alibaba from '../../assets/webssh/providers/alibaba.svg?url'
import googlecloud from '../../assets/webssh/providers/googlecloud.svg?url'
import digitalocean from '../../assets/webssh/providers/digitalocean.svg?url'
import linode from '../../assets/webssh/providers/linode.svg?url'
import vultr from '../../assets/webssh/providers/vultr.svg?url'
import cloudflare from '../../assets/webssh/providers/cloudflare.svg?url'

// Existing brand assets come from @lobehub/icons-static-svg (MIT). Huawei, DigitalOcean, Vultr and
// Cloudflare come from simple-icons (CC0). Oracle is sourced from Oracle's official media resources via
// Wikimedia Commons; Linode uses the official Akamai Cloud logo served by linode.com.
export const WEBSSH_PROVIDER_BRAND_ICONS: Readonly<Record<string, string>> = {
  oracle,
  aws,
  azure,
  huawei,
  tencent,
  alibaba,
  gcp: googlecloud,
  digitalocean,
  linode,
  vultr,
  cloudflare,
}

export function providerBrandIcon(providerId: string): string | null {
  return WEBSSH_PROVIDER_BRAND_ICONS[providerId] ?? null
}
