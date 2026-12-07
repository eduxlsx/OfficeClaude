// Parsers do UPnP-IGD e do NAT-PMP com respostas no formato que roteadores reais mandam (miniupnpd, o UPnP de
// roteadores domésticos e um modem PPPoE). Nenhum teste aqui fala com a rede.
import { describe, expect, it } from 'vitest';
import { externalRequest, gatewayGuesses, mapRequest, parseExternalResponse, parseMapResponse } from './natpmp';
import { classify } from './portmap';
import { isRouterLocation, parseExternalIp, parseIgdDescription, parseSoapFault, parseSsdpResponse, soapEnvelope, ssdpSearch } from './upnp';

const SSDP_MINIUPNPD =
  'HTTP/1.1 200 OK\r\n' +
  'CACHE-CONTROL: max-age=120\r\n' +
  'ST: urn:schemas-upnp-org:device:InternetGatewayDevice:1\r\n' +
  'USN: uuid:3d3cec3a-8cf0-11e0-98ee-001a6bd2d07b::urn:schemas-upnp-org:device:InternetGatewayDevice:1\r\n' +
  'EXT:\r\n' +
  'SERVER: Linux/3.4 UPnP/1.1 MiniUPnPd/2.1\r\n' +
  'LOCATION: http://192.168.1.1:5000/rootDesc.xml\r\n' +
  'OPT: "http://schemas.upnp.org/upnp/1/0/"; ns=01\r\n' +
  '01-NLS: 1\r\n' +
  'BOOTID.UPNP.ORG: 1\r\n' +
  'CONFIGID.UPNP.ORG: 1337\r\n' +
  '\r\n';

const DESC_MINIUPNPD = `<?xml version="1.0"?>
<root xmlns="urn:schemas-upnp-org:device-1-0"><specVersion><major>1</major><minor>0</minor></specVersion>
<device><deviceType>urn:schemas-upnp-org:device:InternetGatewayDevice:1</deviceType><friendlyName>Router</friendlyName>
<serviceList><service><serviceType>urn:schemas-upnp-org:service:Layer3Forwarding:1</serviceType><serviceId>urn:upnp-org:serviceId:L3Forwarding1</serviceId><controlURL>/ctl/L3F</controlURL><eventSubURL>/evt/L3F</eventSubURL><SCPDURL>/L3F.xml</SCPDURL></service></serviceList>
<deviceList><device><deviceType>urn:schemas-upnp-org:device:WANDevice:1</deviceType>
<serviceList><service><serviceType>urn:schemas-upnp-org:service:WANCommonInterfaceConfig:1</serviceType><serviceId>urn:upnp-org:serviceId:WANCommonIFC1</serviceId><controlURL>/ctl/CmnIfCfg</controlURL><eventSubURL>/evt/CmnIfCfg</eventSubURL><SCPDURL>/WANCfg.xml</SCPDURL></service></serviceList>
<deviceList><device><deviceType>urn:schemas-upnp-org:device:WANConnectionDevice:1</deviceType>
<serviceList><service><serviceType>urn:schemas-upnp-org:service:WANIPConnection:1</serviceType><serviceId>urn:upnp-org:serviceId:WANIPConn1</serviceId><controlURL>/ctl/IPConn</controlURL><eventSubURL>/evt/IPConn</eventSubURL><SCPDURL>/WANIPCn.xml</SCPDURL></service></serviceList>
</device></deviceList></device></deviceList><presentationURL>http://192.168.1.1/</presentationURL></device></root>`;

// Modem PPPoE com URLBase e os dois serviços (o IP:2 ganha).
const DESC_PPP = `<?xml version="1.0" encoding="utf-8"?>
<root xmlns="urn:schemas-upnp-org:device-1-0"><URLBase>http://10.0.0.138:49152/</URLBase><device>
<serviceList>
<service><serviceType>urn:schemas-upnp-org:service:WANPPPConnection:1</serviceType><controlURL>upnp/control/WANPPPConn1</controlURL></service>
<service><serviceType>urn:schemas-upnp-org:service:WANIPConnection:2</serviceType><controlURL>upnp/control/WANIPConn2</controlURL></service>
</serviceList></device></root>`;

const SOAP_EXTERNAL_IP = `<?xml version="1.0"?>
<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" s:encodingStyle="http://schemas.xmlsoap.org/soap/encoding/"><s:Body><u:GetExternalIPAddressResponse xmlns:u="urn:schemas-upnp-org:service:WANIPConnection:1"><NewExternalIPAddress>203.0.113.77</NewExternalIPAddress></u:GetExternalIPAddressResponse></s:Body></s:Envelope>`;

const SOAP_FAULT_718 = `<?xml version="1.0"?>
<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" s:encodingStyle="http://schemas.xmlsoap.org/soap/encoding/"><s:Body><s:Fault><faultcode>s:Client</faultcode><faultstring>UPnPError</faultstring><detail><UPnPError xmlns="urn:schemas-upnp-org:control-1-0"><errorCode>718</errorCode><errorDescription>ConflictInMappingEntry</errorDescription></UPnPError></detail></s:Fault></s:Body></s:Envelope>`;

describe('UPnP-IGD', () => {
  it('lê a resposta SSDP do miniupnpd', () => {
    expect(parseSsdpResponse(SSDP_MINIUPNPD)).toEqual({ location: 'http://192.168.1.1:5000/rootDesc.xml', st: 'urn:schemas-upnp-org:device:InternetGatewayDevice:1' });
    expect(parseSsdpResponse('NOTIFY * HTTP/1.1\r\nLOCATION: http://x/\r\n\r\n')).toBeNull();
    expect(ssdpSearch('urn:x')).toContain('MAN: "ssdp:discover"');
  });

  it('só segue LOCATION do próprio roteador (IPv4 privado igual a quem respondeu, http)', () => {
    expect(isRouterLocation('http://192.168.1.1:5000/rootDesc.xml', '192.168.1.1')).toBe(true);
    expect(isRouterLocation('http://192.168.1.1:5000/rootDesc.xml', '192.168.1.50')).toBe(false);
    expect(isRouterLocation('http://8.8.8.8/desc.xml', '8.8.8.8')).toBe(false);
    expect(isRouterLocation('https://192.168.1.1/desc.xml', '192.168.1.1')).toBe(false);
    expect(isRouterLocation('http://user:pw@192.168.1.1/desc.xml', '192.168.1.1')).toBe(false);
    expect(isRouterLocation('http://router.lan/desc.xml', '192.168.1.1')).toBe(false);
  });

  it('acha o serviço WANIPConnection na descrição do miniupnpd', () => {
    expect(parseIgdDescription(DESC_MINIUPNPD, 'http://192.168.1.1:5000/rootDesc.xml')).toEqual({
      serviceType: 'urn:schemas-upnp-org:service:WANIPConnection:1',
      controlUrl: 'http://192.168.1.1:5000/ctl/IPConn',
    });
  });

  it('modem PPPoE: usa URLBase e prefere WANIPConnection:2', () => {
    expect(parseIgdDescription(DESC_PPP, 'http://10.0.0.138:49152/gatedesc.xml')).toEqual({
      serviceType: 'urn:schemas-upnp-org:service:WANIPConnection:2',
      controlUrl: 'http://10.0.0.138:49152/upnp/control/WANIPConn2',
    });
  });

  it('controlURL que sai do roteador é ignorado', () => {
    const evil = DESC_MINIUPNPD.replace('/ctl/IPConn', 'http://203.0.113.5/ctl');
    expect(parseIgdDescription(evil, 'http://192.168.1.1:5000/rootDesc.xml')).toBeNull();
  });

  it('SOAP: IP externo, falha 718 e o envelope montado', () => {
    expect(parseExternalIp(SOAP_EXTERNAL_IP)).toBe('203.0.113.77');
    expect(parseSoapFault(SOAP_FAULT_718)).toBe(718);
    expect(parseSoapFault(SOAP_EXTERNAL_IP)).toBeUndefined();
    const env = soapEnvelope('urn:schemas-upnp-org:service:WANIPConnection:1', 'AddPortMapping', [
      ['NewExternalPort', 4852],
      ['NewPortMappingDescription', 'Office<Claude>'],
    ]);
    expect(env).toContain('<u:AddPortMapping xmlns:u="urn:schemas-upnp-org:service:WANIPConnection:1">');
    expect(env).toContain('<NewExternalPort>4852</NewExternalPort>');
    expect(env).toContain('Office&lt;Claude&gt;');
  });

  it('IP externo privado ou CGNAT = a porta não chega à internet', () => {
    expect(classify('upnp', '203.0.113.77')).toEqual({ state: 'upnp', externalIp: '203.0.113.77' });
    expect(classify('upnp', '100.72.10.3')).toMatchObject({ state: 'cgnat' });
    expect(classify('natpmp', '192.168.0.2')).toMatchObject({ state: 'cgnat' });
  });
});

describe('NAT-PMP', () => {
  it('monta os pedidos', () => {
    expect([...externalRequest()]).toEqual([0, 0]);
    expect([...mapRequest(4852, 4852, 3600)]).toEqual([0, 2, 0, 0, 0x12, 0xf4, 0x12, 0xf4, 0, 0, 0x0e, 0x10]);
  });

  it('lê as respostas gravadas (IP externo e mapeamento)', () => {
    // versão 0, op 128, resultado 0, época 0x00001234, IP 198.51.100.4
    expect(parseExternalResponse(Buffer.from([0, 128, 0, 0, 0, 0, 0x12, 0x34, 198, 51, 100, 4]))).toEqual({ ok: true, ip: '198.51.100.4' });
    // op 130, resultado 0, época, interna 4852, externa 4852, lifetime 3600
    expect(parseMapResponse(Buffer.from([0, 130, 0, 0, 0, 0, 0, 9, 0x12, 0xf4, 0x12, 0xf4, 0, 0, 0x0e, 0x10]))).toEqual({ ok: true, internalPort: 4852, externalPort: 4852, lifetime: 3600 });
    // resultado 2 = não autorizado
    expect(parseMapResponse(Buffer.from([0, 130, 0, 2, 0, 0, 0, 9]))).toEqual({ ok: false, result: 2 });
    expect(parseMapResponse(Buffer.from([1, 2, 3]))).toBeNull();
    expect(parseExternalResponse(Buffer.from([0, 129, 0, 0, 0, 0, 0, 0, 1, 2, 3, 4]))).toBeNull();
  });

  it('candidatos a gateway: o .1 de cada rede privada', () => {
    expect(gatewayGuesses(['192.168.0.23', '10.1.2.3', '192.168.0.40', '8.8.8.8', '127.0.0.1', '100.64.0.5'])).toEqual(['192.168.0.1', '10.1.2.1']);
  });
});
